import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { retryingReplaceAsync, type AsyncReplacementPolicy } from './atomicfile';
import { admitToolPath } from './toolownership';
import { revisionOf, supportedFileIdentity } from './transcript';
import {
  COMPACT_LIMITS,
  compactObservationAfterWindowEnd,
  validContinuation,
  type CompactBinding,
  type CompactPersistence,
  type CompactReceipt,
} from './compactrequest';

interface Lease {
  activation: string;
  pid: number;
}
interface LeaseHead extends Lease {
  file: string;
  stat: fs.BigIntStats;
}
type ReplaceReceipt = (file: string, text: string, previous: fs.BigIntStats) => Promise<void>;

const receiptStaging =
  /^([a-f0-9]{24})\.([1-9][0-9]*)\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.staging$/;
const ADMITTED_RECEIPT_BYTES = 64 * 1024;
// Settling an ended window adds fixed outcome text and a terminal time to a saved receipt.
const SETTLED_RECEIPT_BYTES = ADMITTED_RECEIPT_BYTES + 256;
function sameFileIdentity(current: fs.BigIntStats | undefined, original: fs.BigIntStats): current is fs.BigIntStats {
  return !!current?.isFile() && current.dev === original.dev && current.ino === original.ino;
}

function unchangedFile(file: string, original: fs.BigIntStats): boolean {
  const current = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return (
    sameFileIdentity(current, original) &&
    current.size === original.size &&
    current.mtimeNs === original.mtimeNs &&
    current.ctimeNs === original.ctimeNs
  );
}

const activationValid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
export function dead(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

// Uses the immutable successor and release format of question recovery. Only complete files become leases.
export class CompactStore implements CompactPersistence {
  private released = false;
  private acquired = false;
  private closing = false;
  private queue: Promise<void> = Promise.resolve();
  private readonly root: string;
  private readonly replacementOperation: ReturnType<typeof retryingReplaceAsync>;
  constructor(
    root: string,
    private readonly activation: string,
    private readonly now = Date.now,
    private readonly endedProcess = dead,
    private readonly pid = process.pid,
    private readonly limits = { records: COMPACT_LIMITS.records as number, bytes: 16 * 1024 * 1024 },
    replacement?: AsyncReplacementPolicy,
  ) {
    if (!activationValid(activation)) throw new Error('Continuation storage is unavailable.');
    this.root = path.resolve(root);
    this.replacementOperation = retryingReplaceAsync(replacement);
  }
  private readJson(file: string, limit = SETTLED_RECEIPT_BYTES): { value: unknown; stat: fs.BigIntStats } {
    admitToolPath(path.dirname(file));
    const before = fs.lstatSync(file, { bigint: true });
    if (
      !before.isFile() ||
      before.isSymbolicLink() ||
      !supportedFileIdentity(revisionOf(before)) ||
      before.size > limit ||
      (process.platform !== 'win32' && before.uid !== BigInt(process.getuid!()))
    )
      throw new Error('Continuation storage is unavailable.');
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (process.platform === 'win32' ? 0 : fs.constants.O_NONBLOCK));
    try {
      const opened = fs.fstatSync(fd, { bigint: true });
      if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size)
        throw new Error('Continuation storage changed.');
      const bytes = Buffer.alloc(limit + 1);
      const length = fs.readSync(fd, bytes, 0, bytes.length, 0);
      const after = fs.lstatSync(file, { bigint: true });
      if (
        !after.isFile() ||
        after.isSymbolicLink() ||
        length > limit ||
        after.dev !== opened.dev ||
        after.ino !== opened.ino ||
        after.size !== opened.size
      )
        throw new Error('Continuation storage changed.');
      const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
      return { value, stat: after };
    } finally {
      fs.closeSync(fd);
    }
  }
  private lease(): LeaseHead | null {
    let name = 'initial';
    const seen = new Set<string>();
    for (let count = 0; count < 4096; count++) {
      const file = path.join(this.root, 'leases', name);
      let record: { value: unknown; stat: fs.BigIntStats };
      try {
        record = this.readJson(file, 256);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT')
          return name === 'initial'
            ? null
            : (() => {
                throw error;
              })();
        throw error;
      }
      const value = record.value as Lease;
      if (
        !value ||
        !activationValid(value.activation) ||
        !Number.isSafeInteger(value.pid) ||
        value.pid <= 0 ||
        seen.has(value.activation)
      )
        throw new Error('Continuation ownership is unavailable.');
      seen.add(value.activation);
      const next = `${value.activation}.next`;
      try {
        fs.lstatSync(path.join(this.root, 'leases', next));
        name = next;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ...value, file, stat: record.stat };
        throw error;
      }
    }
    throw new Error('Continuation ownership history is full.');
  }
  private isReleased(owner: string): boolean {
    try {
      return this.readJson(path.join(this.root, 'leases', `${owner}.released`), 256).value === true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }
  ended(owner: string): boolean {
    return this.endedOwners([owner]).has(owner);
  }
  private endedOwners(owners: Iterable<string>): Map<string, number> {
    const pending = new Set([...owners].filter(activationValid));
    const ended = new Map<string, number>();
    try {
      let name = 'initial';
      const seen = new Set<string>();
      for (let count = 0; pending.size && count < 4096; count++) {
        const lease = this.readJson(path.join(this.root, 'leases', name), 256).value as Lease;
        if (
          !activationValid(lease.activation) ||
          !Number.isSafeInteger(lease.pid) ||
          lease.pid <= 0 ||
          seen.has(lease.activation)
        )
          break;
        seen.add(lease.activation);
        if (pending.delete(lease.activation)) {
          try {
            if (this.isReleased(lease.activation) || this.endedProcess(lease.pid))
              ended.set(lease.activation, lease.pid);
          } catch {
            /* Unknown owner evidence leaves its receipts unchanged. */
          }
        }
        name = `${lease.activation}.next`;
      }
    } catch {
      /* Unknown ownership preserves the observed outcome. */
    }
    return ended;
  }
  private stagingPath(file: string): string {
    return path.join(path.dirname(file), `${this.activation}.${this.pid}.${randomUUID()}.staging`);
  }
  private publish(file: string, value: unknown): void {
    // A crash during staging leaves no authoritative partial lease or receipt. link is exclusive publication.
    const staging = this.stagingPath(file);
    const fd = fs.openSync(staging, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(value));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.linkSync(staging, file);
    } finally {
      fs.unlinkSync(staging);
    }
  }
  private claim(): LeaseHead | null {
    if (this.released) return null;
    admitToolPath(this.root);
    fs.mkdirSync(path.join(this.root, 'leases'), { recursive: true, mode: 0o700 });
    this.leaseBytes();
    const previous = this.lease();
    if (previous?.activation === this.activation && previous.pid === this.pid) {
      this.acquired = true;
      return previous;
    }
    if (previous && !this.isReleased(previous.activation) && !this.endedProcess(previous.pid)) return null;
    try {
      this.publish(path.join(this.root, 'leases', previous ? `${previous.activation}.next` : 'initial'), {
        activation: this.activation,
        pid: this.pid,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const current = this.lease();
    this.acquired = current?.activation === this.activation && current.pid === this.pid;
    return this.acquired ? current : null;
  }
  private checkLease(lease: LeaseHead): void {
    const directory = path.dirname(lease.file);
    admitToolPath(directory);
    // The lease history is immutable. A writer loses the current lease through release or a successor.
    if (
      this.released ||
      !unchangedFile(lease.file, lease.stat) ||
      fs.lstatSync(path.join(directory, this.activation + '.next'), { throwIfNoEntry: false }) ||
      fs.lstatSync(path.join(directory, this.activation + '.released'), { throwIfNoEntry: false })
    )
      throw new Error('Continuation ownership changed.');
  }
  private leaseBytes(): number {
    const names = this.names(path.join(this.root, 'leases'), 8192);
    let bytes = 0;
    for (const name of names) {
      if (!/^(?:initial|[a-f0-9]{24}\.(?:next|released)|[a-f0-9]{24}\.[0-9]+\.[a-f0-9-]{36}\.staging)$/.test(name))
        throw new Error('Continuation ownership contains unfamiliar files.');
      const file = path.join(this.root, 'leases', name);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256)
        throw new Error('Continuation ownership is unavailable.');
      bytes += stat.size;
    }
    return bytes;
  }
  private names(directory: string, limit: number): string[] {
    const opened = fs.opendirSync(directory);
    const names: string[] = [];
    try {
      for (let entry = opened.readSync(); entry; entry = opened.readSync()) {
        if (names.length === limit) throw new Error('Continuation storage is full.');
        names.push(entry.name);
      }
    } finally {
      opened.closeSync();
    }
    return names;
  }
  private file(id: string): string {
    if (!/^[a-f0-9]{24}:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))
      throw new Error('Continuation request is unavailable.');
    return path.join(this.root, createHash('sha256').update(id).digest('hex') + '.json');
  }
  private valid(receipt: CompactReceipt): boolean {
    const continuation = receipt?.observation?.continuation;
    return (
      receipt?.version === 1 &&
      activationValid(receipt.owner) &&
      receipt.binding?.activation === receipt.owner &&
      // A session whose row the catalog has not published yet records no authority or source identity.
      (receipt.binding.authority === undefined || typeof receipt.binding.authority === 'string') &&
      typeof receipt.binding.assignmentId === 'string' &&
      (receipt.binding.sourceIdentity === undefined || typeof receipt.binding.sourceIdentity === 'string') &&
      Number.isFinite(receipt.admittedAt) &&
      (receipt.terminalAt === null || Number.isFinite(receipt.terminalAt)) &&
      !!continuation &&
      validContinuation(continuation.text, continuation.sha256) &&
      ['waiting', 'preparing', 'attempting', 'accepted', 'cancelled', 'refused', 'uncertain'].includes(
        continuation.state,
      ) &&
      receipt.observation.requestId.startsWith(receipt.owner + ':')
    );
  }
  read(id: string): CompactReceipt | null {
    try {
      const receipt = this.readJson(this.file(id)).value as CompactReceipt;
      if (!this.valid(receipt) || receipt.observation.requestId !== id || this.expired(receipt)) return null;
      return receipt;
    } catch {
      return null;
    }
  }
  private expired(receipt: CompactReceipt): boolean {
    return receipt.terminalAt !== null && this.now() >= receipt.terminalAt + COMPACT_LIMITS.retentionMs;
  }
  private records(lease?: LeaseHead): { file: string; receipt: CompactReceipt; stat: fs.BigIntStats; bytes: number }[] {
    // A writer can leave one staging file even when the receipt directory is full.
    const names = this.names(this.root, this.limits.records + (lease ? 2 : 1)).filter((name) => name !== 'leases');
    if (lease) this.removeEndedStaging(names, lease);
    if (names.length > this.limits.records) throw new Error('Continuation storage is full.');
    return names.map((name) => {
      if (!/^[a-f0-9]{64}\.json$/.test(name))
        throw new Error('Continuation storage contains unfinished or unfamiliar files.');
      const file = path.join(this.root, name);
      const { value, stat } = this.readJson(file);
      const receipt = value as CompactReceipt;
      if (!this.valid(receipt) || this.file(receipt.observation.requestId) !== file)
        throw new Error('Saved continuation is unreadable.');
      return { file, receipt, stat, bytes: Number(stat.size) };
    });
  }
  private removeEndedStaging(names: string[], lease: LeaseHead): void {
    const staging = names.flatMap((name, index) => {
      const match = receiptStaging.exec(name);
      return match ? [{ name, index, owner: match[1], pid: Number(match[2]) }] : [];
    });
    if (!staging.length) return;
    const ended = this.endedOwners(staging.map(({ owner }) => owner));
    this.checkLease(lease);
    for (const { name, index, owner, pid } of staging.reverse()) {
      const file = path.join(this.root, name);
      const stat = fs.lstatSync(file, { bigint: true });
      if (
        owner === this.activation ||
        ended.get(owner) !== pid ||
        !stat.isFile() ||
        !supportedFileIdentity(revisionOf(stat)) ||
        stat.nlink !== 1n ||
        stat.size > SETTLED_RECEIPT_BYTES ||
        (process.platform !== 'win32' && stat.uid !== BigInt(process.getuid!())) ||
        !unchangedFile(file, stat)
      )
        continue;
      fs.unlinkSync(file);
      names.splice(index, 1);
    }
  }
  private serialize(
    work: (ended: ReadonlyMap<string, number>, replace: ReplaceReceipt) => void | Promise<void>,
    reclaim = false,
  ): Promise<void> {
    if (this.closing) return Promise.reject(new Error('Continuation storage closed.'));
    const result = this.queue.then(async () => {
      const lease = this.claim();
      if (!lease) throw new Error('Another window owns saved continuations.');
      const records = this.records(lease);
      const owners = new Set<string>();
      const updates = [];
      for (const { file, receipt, stat } of records) {
        if (receipt.owner === this.activation) continue;
        const observation = compactObservationAfterWindowEnd(receipt.observation);
        if (observation !== receipt.observation) {
          updates.push({ file, receipt, stat, observation });
          owners.add(receipt.owner);
        }
        if (reclaim && receipt.terminalAt !== null) owners.add(receipt.owner);
      }
      const ended = this.endedOwners(owners);
      const rename = this.replacementOperation();
      const replace: ReplaceReceipt = (file, text, previous) => this.replace(file, text, previous, lease, rename);
      for (const { file, receipt, stat, observation } of updates) {
        if (!ended.has(receipt.owner)) continue;
        const text = JSON.stringify({ ...receipt, observation, terminalAt: receipt.terminalAt ?? this.now() });
        if (Buffer.byteLength(text) <= SETTLED_RECEIPT_BYTES) await replace(file, text, stat);
      }
      this.checkLease(lease);
      return work(ended, replace);
    });
    this.queue = result.catch(() => {});
    return result;
  }
  private async replace(
    file: string,
    text: string,
    previous: fs.BigIntStats,
    lease: LeaseHead,
    rename: ReturnType<CompactStore['replacementOperation']>,
  ): Promise<void> {
    const directory = path.dirname(file);
    admitToolPath(directory);
    const temporary = this.stagingPath(file);
    const fd = fs.openSync(temporary, 'wx', 0o600);
    let staged: fs.BigIntStats | undefined;
    let renamed = false;
    try {
      try {
        staged = fs.fstatSync(fd, { bigint: true });
        fs.writeFileSync(fd, text);
        fs.fsyncSync(fd);
        staged = fs.fstatSync(fd, { bigint: true });
      } finally {
        fs.closeSync(fd);
      }
      if (!staged.isFile() || !supportedFileIdentity(revisionOf(staged)))
        throw new Error('Continuation storage changed.');
      const original = staged;
      await rename(temporary, file, () => {
        this.checkLease(lease);
        if (!unchangedFile(file, previous) || !unchangedFile(temporary, original))
          throw new Error('Continuation storage changed.');
      });
      renamed = true;
    } finally {
      if (!renamed) {
        try {
          admitToolPath(directory);
          const current = fs.lstatSync(temporary, { bigint: true, throwIfNoEntry: false });
          if (staged && sameFileIdentity(current, staged)) fs.unlinkSync(temporary);
        } catch {
          // Leave a temporary that cannot be removed.
        }
      }
    }
  }
  reserve(snapshot: CompactReceipt | (() => CompactReceipt)): Promise<void> {
    return this.serialize((ended) => {
      const receipt = typeof snapshot === 'function' ? snapshot() : snapshot;
      if (!this.valid(receipt) || receipt.owner !== this.activation)
        throw new Error('Continuation storage is unavailable.');
      const text = JSON.stringify(receipt);
      if (Buffer.byteLength(text) > ADMITTED_RECEIPT_BYTES) throw new Error('The continuation is too large to save.');
      let records = this.records();
      for (const entry of records)
        if (
          this.expired(entry.receipt) &&
          entry.receipt.terminalAt !== null &&
          entry.receipt.observation.continuation!.write !== 'unknown' &&
          (entry.receipt.owner === this.activation || ended.has(entry.receipt.owner))
        )
          fs.unlinkSync(entry.file);
      records = this.records();
      const eligible = records
        .filter(
          ({ receipt }) =>
            receipt.terminalAt !== null &&
            !['waiting', 'preparing', 'attempting'].includes(receipt.observation.continuation!.state) &&
            receipt.observation.continuation!.write !== 'unknown' &&
            (receipt.owner === this.activation || ended.has(receipt.owner)),
        )
        .sort((a, b) => a.receipt.terminalAt! - b.receipt.terminalAt!);
      const full = () =>
        records.length >= this.limits.records ||
        records.reduce((sum, entry) => sum + entry.bytes, Buffer.byteLength(text) + this.leaseBytes()) >
          this.limits.bytes;
      for (const entry of eligible) {
        if (!full()) break;
        fs.unlinkSync(entry.file);
        records = records.filter((current) => current !== entry);
      }
      if (full()) throw new Error('Saved continuations are full.');
      this.publish(this.file(receipt.observation.requestId), receipt);
    }, true);
  }
  save(receipt: CompactReceipt, inferredBinding?: Readonly<CompactBinding>): Promise<void> {
    return this.serialize((_ended, replace) => {
      const file = this.file(receipt.observation.requestId);
      const { value, stat } = this.readJson(file);
      const previous = value as CompactReceipt;
      if (
        !this.valid(previous) ||
        !this.valid(receipt) ||
        previous.owner !== this.activation ||
        receipt.owner !== this.activation ||
        previous.observation.continuation?.sha256 !== receipt.observation.continuation?.sha256 ||
        (JSON.stringify(previous.binding) !== JSON.stringify(receipt.binding) &&
          !(
            inferredBinding &&
            JSON.stringify(previous.binding) === JSON.stringify(inferredBinding) &&
            previous.observation.toolId === '' &&
            receipt.observation.toolId !== '' &&
            receipt.binding.provider === inferredBinding.provider &&
            receipt.binding.sessionId === inferredBinding.sessionId &&
            receipt.binding.childGeneration === inferredBinding.childGeneration &&
            (inferredBinding.authority === undefined || receipt.binding.authority === inferredBinding.authority) &&
            (inferredBinding.sourceIdentity === undefined ||
              receipt.binding.sourceIdentity === inferredBinding.sourceIdentity)
          ))
      )
        throw new Error('Continuation ownership changed.');
      const text = JSON.stringify(receipt);
      if (Buffer.byteLength(text) > ADMITTED_RECEIPT_BYTES) throw new Error('The continuation is too large to save.');
      return replace(file, text, stat);
    });
  }
  release(): void {
    this.closing = true;
    void this.queue
      .then(() => {
        try {
          if (this.acquired && this.claim())
            this.publish(path.join(this.root, 'leases', `${this.activation}.released`), true);
        } finally {
          this.released = true;
        }
      })
      .catch(() => {
        this.released = true;
      });
  }
}
