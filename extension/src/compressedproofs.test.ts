import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { test, vi } from 'vitest';
import {
  CompressedProofs,
  type CompressedProofCounts,
  type CompressedProofFiles,
  type CompressedProofOptions,
} from './compressedproofs.ts';
import { tempDir } from './temproot.ts';

const encode = (zlib as { zstdCompressSync?: (input: Buffer) => Buffer }).zstdCompressSync;
const DAY = 24 * 60 * 60_000;
const SESSION = '019a0000-0000-7000-8000-00000000c0de';
const opening = (id = SESSION, extra = '') =>
  JSON.stringify({ timestamp: '2026-01-01T00:00:00.000Z', type: 'session_meta', payload: { id, cwd: '/repo', extra } });
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

type Operation = keyof CompressedProofFiles | 'stat' | 'read';
type Hook = (operation: Operation, file: string, call: () => Promise<any>) => Promise<any>;

// One Arc home with its launches and their compressed children.
function proofStore() {
  const root = tempDir('compressed-proofs-');
  const home = path.join(root, 'home');
  const folder = path.join(home, 'cache', 'dispatch-compressed-proofs-v1');
  // `signed` holds the bytes that the launch writer hashed, and `file` holds the bytes of the compressed rollout.
  const launch = (signed: Buffer, file: Buffer | null, startup: object = {}, accepted: object | null = {}) => {
    const launchId = randomUUID();
    const plain = path.join(root, `rollout-${launchId}.jsonl`);
    const directory = path.join(home, 'dispatch', launchId);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(
      path.join(directory, 'startup.json'),
      JSON.stringify({ launchId, file: plain, bytes: signed.length, sha256: sha256(signed), ...startup }),
    );
    if (accepted)
      fs.writeFileSync(path.join(directory, 'accepted.json'), JSON.stringify({ sessionId: SESSION, ...accepted }));
    if (file) fs.writeFileSync(`${plain}.zst`, file);
    return { launchId, plain, twin: `${plain}.zst`, record: path.join(folder, `${launchId}.json`) };
  };
  return { root, home, folder, launch };
}
type Launch = ReturnType<ReturnType<typeof proofStore>['launch']>;

const read = (launch: Launch) =>
  fs.existsSync(launch.record) ? JSON.parse(fs.readFileSync(launch.record, 'utf8')) : null;
const temporaries = (folder: string) =>
  fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => name.endsWith('.tmp')) : [];

// The phase of one worker under a held clock. Files are real, and `hook` can hold, fail or replace each call.
function proofWorker(home: string, options: Partial<CompressedProofOptions> & { hook?: Hook; wall?: number } = {}) {
  const clock = { now: 1_000, wall: options.wall ?? Date.UTC(2026, 5, 1) };
  const timers: Array<{ at: number; run: () => void }> = [];
  const posts: Array<CompressedProofCounts & { at: number }> = [];
  const calls: Array<{ operation: Operation; file: string }> = [];
  const state = { idle: true };
  const call = (operation: Operation, file: string, run: () => Promise<any>) => {
    calls.push({ operation, file });
    return options.hook ? options.hook(operation, file, run) : run();
  };
  const files: Record<string, (...args: any[]) => Promise<any>> = Object.fromEntries(
    (['lstat', 'mkdir', 'writeFile', 'rename', 'unlink'] as const).map((name) => [
      name,
      (file: string, ...rest: unknown[]) => call(name, file, () => (fs.promises[name] as any)(file, ...rest)),
    ]),
  );
  files.open = (file: string, flags: string) =>
    call('open', file, async () => {
      const handle = await fs.promises.open(file, flags);
      return {
        stat: (...rest: any[]) => call('stat', file, () => (handle.stat as any)(...rest)),
        read: (...rest: any[]) => call('read', file, () => (handle.read as any)(...rest)),
        close: () => handle.close(),
      };
    });
  const phase = new CompressedProofs({
    home: () => home,
    idle: () => state.idle,
    post: (counts) => posts.push({ ...structuredClone(counts), at: clock.now }),
    files: files as unknown as CompressedProofFiles,
    now: () => clock.now,
    wallNow: () => clock.wall,
    schedule: (milliseconds, run) => {
      const timer = { at: clock.now + milliseconds, run };
      timers.push(timer);
      return () => {
        if (timers.includes(timer)) timers.splice(timers.indexOf(timer), 1);
      };
    },
    ...options,
  });
  // The clock stands still during a run, so only a hook moves it there.
  const running = () => !!(phase as unknown as { running: unknown }).running;
  const next = () => {
    if (running()) return;
    const timer = timers.sort((left, right) => left.at - right.at).shift();
    if (!timer) return;
    clock.now = Math.max(clock.now, timer.at);
    timer.run();
  };
  const work = () => {
    const total: Record<string, number> = {};
    for (const post of posts)
      for (const [name, value] of Object.entries(post.work)) total[name] = (total[name] ?? 0) + value;
    return total;
  };
  const note = (...launches: Launch[]) => phase.noteReply(new Map(launches.map(({ launchId }) => [launchId, 'file'])));
  // Fires each timer in turn until no timer is left, so every launch has its answer and every counter is posted.
  const settle = () =>
    vi.waitFor(
      () => {
        next();
        assert.equal(timers.length, 0, 'a timer waits');
        assert.equal(posts.at(-1)?.gauges.compressedProofPending, 0, 'a launch waits');
      },
      { interval: 1, timeout: 10_000 },
    );
  const decodes = () =>
    new Set(
      calls.filter(({ file, operation }) => operation === 'open' && file.endsWith('.zst')).map(({ file }) => file),
    ).size;
  return { phase, running, clock, timers, posts, calls, state, next, work, note, settle, decodes };
}

// The counters of one name prefix that are not zero.
const counted = (work: Record<string, number>, prefix: string) =>
  Object.fromEntries(Object.entries(work).filter(([name]) => name.startsWith(prefix)));

test.skipIf(!encode)('a compressed child that holds the bytes of its launch record proves', async () => {
  const store = proofStore();
  const first = opening();
  const body = Buffer.from(`${first}\n${'{"type":"event_msg"}\n'.repeat(400)}`);
  const inside = body.subarray(0, first.length + 30);
  const whole = Buffer.from(first);
  const skippable = Buffer.alloc(8 + 20);
  skippable.writeUInt32LE(0x184d2a50);
  skippable.writeUInt32LE(20, 4);
  const launches = {
    'a prefix that ends inside a later line': store.launch(inside, encode!(body)),
    'a prefix without a line break before one': store.launch(whole, encode!(body)),
    'a prefix that is the whole file': store.launch(whole, encode!(whole)),
    'a frame that ends below the prefix length': store.launch(
      inside,
      Buffer.concat([
        encode!(body.subarray(0, 40)),
        skippable,
        encode!(body.subarray(40, 90)),
        encode!(body.subarray(90)),
      ]),
    ),
  };
  const worker = proofWorker(store.home);
  worker.note(...Object.values(launches));
  await worker.settle();
  for (const [name, launch] of Object.entries(launches)) assert.equal(read(launch)?.result, 'proved', name);

  const launch = launches['a prefix that ends inside a later line'];
  const stat = fs.lstatSync(launch.twin, { bigint: true });
  const { mtimeMs, ...record } = read(launch);
  assert.equal(Math.floor(mtimeMs), Number(stat.mtimeMs));
  assert.deepEqual(record, {
    launchId: launch.launchId,
    file: launch.twin,
    dev: String(stat.dev),
    ino: String(stat.ino),
    size: Number(stat.size),
    bytes: inside.length,
    sha256: sha256(inside),
    acceptedSessionId: SESSION,
    decodedSessionId: SESSION,
    result: 'proved',
    provedAt: worker.clock.wall,
  });
  assert.deepEqual(worker.posts.at(-1)!.gauges, {
    compressedProofCandidates: 4,
    'compressedProofCurrent:proved': 4,
    'compressedProofCurrent:refuted': 0,
    compressedProofPending: 0,
  });
  assert.deepEqual(counted(worker.work(), 'compressedProofWritten'), { 'compressedProofWritten:proved': 4 });
  // Each proof keeps the byte after its prefix at most, and the whole file has none.
  assert.equal(worker.work().compressedProofDecodedBytes, (inside.length + 1) * 2 + whole.length + 1 + whole.length);
  assert.deepEqual(temporaries(store.folder), []);

  // A second worker finds the records.
  const second = proofWorker(store.home, { wall: worker.clock.wall + DAY });
  second.note(...Object.values(launches));
  await second.settle();
  assert.equal(second.decodes(), 0, 'a second worker decoded a file with a current record');
  assert.equal(second.posts.at(-1)!.gauges['compressedProofCurrent:proved'], 4);
});

test.skipIf(!encode)('a compressed child that differs from its launch record refutes with a reason', async () => {
  const store = proofStore();
  const signed = Buffer.from(`${opening()}\n${'a'.repeat(200)}`);
  const other = Buffer.from(`${opening()}\n${'a'.repeat(150)}${'b'.repeat(100)}`);
  const launches = {
    digest: store.launch(signed, encode!(other)),
    session: store.launch(signed, encode!(signed), {}, { sessionId: randomUUID() }),
    short: store.launch(signed, Buffer.concat([encode!(signed.subarray(0, 60)), encode!(signed.subarray(60, 199))])),
  };
  const worker = proofWorker(store.home);
  worker.note(...Object.values(launches));
  await worker.settle();
  for (const [reason, launch] of Object.entries(launches)) {
    const { result, reason: saved, decodedSessionId } = read(launch);
    assert.deepEqual([result, saved, decodedSessionId], ['refuted', reason, SESSION], reason);
  }
  assert.deepEqual(counted(worker.work(), 'compressedProofWritten'), {
    'compressedProofWritten:refuted:digest': 1,
    'compressedProofWritten:refuted:session': 1,
    'compressedProofWritten:refuted:short': 1,
  });
  assert.equal(worker.posts.at(-1)!.gauges['compressedProofCurrent:refuted'], 3);
});

test.skipIf(!encode)('a launch that a proof cannot answer writes no record', async () => {
  const store = proofStore();
  const signed = Buffer.from(`${opening()}\n${'a'.repeat(200)}`);
  const good = encode!(signed);
  const padding = Buffer.alloc(8 + 1024 * 1024);
  padding.writeUInt32LE(0x184d2a50);
  padding.writeUInt32LE(1024 * 1024, 4);
  const corrupt = Buffer.from(good);
  corrupt.fill(0xff, 4, 12);
  const line = Buffer.from(opening());
  const plain = store.launch(signed, good);
  fs.writeFileSync(plain.plain, signed);
  const link = store.launch(signed, good);
  const unidentified = store.launch(signed, good);
  const [unopened, unread] = [store.launch(signed, good), store.launch(signed, good)];
  const bindings = [
    ['open', path.join(store.home, 'dispatch', unopened.launchId, 'startup.json')],
    ['read', path.join(store.home, 'dispatch', unread.launchId, 'accepted.json')],
  ];
  const cases: Array<[string, Launch]> = [
    ['Skipped:plain', plain],
    ['Skipped:compressed', store.launch(signed, good, { file: path.join(store.root, 'rollout.jsonl.zst') })],
    ['Skipped:file', store.launch(signed, null)],
    ['Skipped:file', link],
    ['Skipped:identity', unidentified],
    ['Skipped:bytes', store.launch(signed, good, { bytes: 128 * 1024 + 1 })],
    ['Skipped:bytes', store.launch(signed, good, { bytes: 0 })],
    ['Skipped:fields', store.launch(signed, good, { sha256: 7 })],
    ['Skipped:fields', store.launch(signed, good, { padding: 'x'.repeat(64 * 1024) })],
    ['Skipped:fields', store.launch(signed, good, {}, null)],
    ['Skipped:input', store.launch(signed, Buffer.concat([padding, good]))],
    ['Skipped:opening', store.launch(line, encode!(Buffer.concat([line, Buffer.from(' \n')])))],
    ['Errors:truncated', store.launch(signed, encode!(signed.subarray(0, 150)).subarray(0, -1))],
    ['Errors:decode', store.launch(signed, corrupt)],
    ['Errors:read', unopened],
    ['Errors:read', unread],
  ];
  const worker = proofWorker(store.home, {
    hook: async (operation, file, call) => {
      if (bindings.some(([failing, binding]) => operation === failing && file === binding))
        throw Object.assign(new Error('refused'), { code: 'EACCES' });
      const answer = await call();
      if (operation === 'lstat' && file === link.twin)
        return Object.create(answer, { isFile: { value: () => false }, isSymbolicLink: { value: () => true } });
      if (operation === 'lstat' && file === unidentified.twin) return Object.create(answer, { ino: { value: 0n } });
      return answer;
    },
  });
  for (const [reason, launch] of cases) {
    const before = worker.work();
    worker.clock.now += 5_000;
    worker.note(launch);
    await worker.settle();
    const changed = Object.entries(worker.work())
      .filter(([name, value]) => /Skipped|Errors|Written/.test(name) && value !== (before[name] ?? 0))
      .map(([name, value]) => [name, value - (before[name] ?? 0)]);
    // A failure takes three tries for one revision.
    assert.deepEqual(changed, [[`compressedProof${reason}`, reason.startsWith('Errors') ? 3 : 1]], reason);
    assert.equal(read(launch), null, reason);
  }
  assert.deepEqual(temporaries(store.folder), []);
  // A day later each launch is read again, and a revision that had its three tries takes no other.
  worker.clock.now += DAY;
  worker.phase.noteReply(new Map());
  await worker.settle();
  const { 'compressedProofErrors:truncated': truncated, 'compressedProofErrors:decode': decode } = worker.work();
  assert.deepEqual([worker.work()['compressedProofSkipped:plain'], truncated, decode], [2, 3, 3]);
});

// The file grows by one frame after its bytes were read, so the prefix still matches and only the revision tells.
test.skipIf(!encode)(
  'a file that changes during its proof writes nothing until a proof of the new revision',
  async () => {
    for (const during of ['read', 'writeFile', 'last record read'] as const) {
      const store = proofStore();
      const signed = Buffer.from(`${opening()}\n${'a'.repeat(200)}`);
      const launch = store.launch(signed, encode!(signed));
      const grows = Array.from({ length: 4 }, () => () => fs.appendFileSync(launch.twin, encode!(signed)));
      const worker = proofWorker(store.home, {
        hook: async (operation, file, call) => {
          const answered = call();
          await answered.catch(() => undefined);
          const reached =
            during === 'last record read'
              ? file === launch.record && operation === 'open' && temporaries(store.folder).length > 0
              : operation === during && (operation === 'writeFile' || file === launch.twin);
          if (reached) grows.pop()?.();
          return answered;
        },
      });
      worker.note(launch);
      await worker.settle();
      // Four revisions fail once each, so no revision reaches its three tries.
      assert.equal(worker.work()['compressedProofErrors:revision'], 4, during);
      const count = (wanted: Operation) => worker.calls.filter(({ operation }) => operation === wanted).length;
      // A change before the end of the decode starts no write.
      assert.deepEqual([count('writeFile'), count('rename')], [during === 'read' ? 1 : 5, 1], during);
      assert.equal(read(launch).size, fs.statSync(launch.twin).size, during);
      assert.deepEqual(temporaries(store.folder), [], during);
    }
  },
);

test.skipIf(!encode)('a record holds for its launch and its revision until it is due', async () => {
  const store = proofStore();
  const signed = Buffer.from(`${opening()}\n${'a'.repeat(200)}`);
  const launches = Array.from({ length: 16 }, () => store.launch(signed, encode!(signed)));
  const first = proofWorker(store.home);
  first.note(...launches);
  await first.settle();
  const provedAt = first.clock.wall;
  const [kept, late, future, malformed, large, unreadable, ...changed] = launches;
  const edit = (launch: Launch, fields: object) =>
    fs.writeFileSync(launch.record, JSON.stringify({ ...read(launch), ...fields }));
  edit(kept, { decodedSessionId: 'another' });
  edit(late, { provedAt: provedAt - 8 * DAY - 1 });
  edit(future, { provedAt: provedAt + 60_000 });
  fs.writeFileSync(malformed.record, '{');
  edit(large, { padding: 'x'.repeat(64 * 1024) });
  const fields = [
    { dev: 'x' },
    { ino: 'x' },
    { size: 1 },
    { mtimeMs: 1 },
    { bytes: 1 },
    { sha256: 'x' },
    { acceptedSessionId: 'x' },
    { file: 'x' },
    { result: 'refuted' },
    { result: 'refuted', reason: 'x' },
  ];
  assert.equal(fields.length, changed.length);
  fields.forEach((field, index) => edit(changed[index], field));

  const second = proofWorker(store.home, {
    wall: provedAt + 1,
    hook: (operation, file, call) =>
      operation === 'read' && file === unreadable.record ? Promise.reject(new Error('refused')) : call(),
  });
  second.note(...launches);
  await second.settle();
  assert.equal(second.decodes(), launches.length - 1);
  assert.equal(read(kept).provedAt, provedAt, 'a current record that is not due was replaced');
  for (const launch of launches.slice(1)) assert.equal(read(launch).provedAt, provedAt + 1);
  assert.equal(second.work().compressedProofDue, 2);

  // Each launch adds a share of a day to the seven days.
  const early = proofWorker(store.home, { wall: provedAt + 7 * DAY });
  early.note(...launches);
  await early.settle();
  assert.equal(early.decodes(), 0, 'a record was due within seven days');
  const share = proofWorker(store.home, { wall: provedAt + 7.5 * DAY });
  const hash = (launch: Launch) => createHash('sha256').update(launch.launchId).digest().readUInt32BE(0) / 2 ** 32;
  share.note(...launches);
  await share.settle();
  assert.equal(share.decodes(), launches.filter((launch) => hash(launch) < 0.5).length);
});

// The files are in memory, because the limit needs 502 launches. They share one rollout.
test.skipIf(!encode)('one worker runs at most 500 second proofs, and an abort counts none', async () => {
  const home = path.resolve('memory');
  const plain = path.join(home, 'rollout.jsonl');
  const twin = `${plain}.zst`;
  const signed = Buffer.from(`${opening()}\n`);
  const held = new Map([[twin, encode!(signed)]]);
  const size = held.get(twin)!.length;
  const stat = { isFile: () => true, dev: 1n, ino: 2n, size: BigInt(size), mtimeMs: 3n, mtimeNs: 3_000_000n };
  const find = (file: string) => {
    const bytes = held.get(file);
    if (!bytes) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
    return bytes;
  };
  const save = (file: string, value: object) => held.set(file, Buffer.from(JSON.stringify(value)));
  const binding = { bytes: signed.length, sha256: sha256(signed) };
  const revision = { dev: '1', ino: '2', size, mtimeMs: 3 };
  const launches = Array.from({ length: 502 }, () => {
    const launchId = randomUUID();
    const record = path.join(home, 'cache', 'dispatch-compressed-proofs-v1', `${launchId}.json`);
    save(path.join(home, 'dispatch', launchId, 'startup.json'), { file: plain, ...binding });
    save(path.join(home, 'dispatch', launchId, 'accepted.json'), { sessionId: SESSION });
    const bound = { launchId, file: twin, acceptedSessionId: SESSION, ...binding, ...revision };
    save(record, { ...bound, result: 'proved', provedAt: 0 });
    return { launchId, record };
  });
  let stops = 0;
  const files = {
    lstat: async (file: string) => (find(file), stat),
    open: async (file: string) => {
      const bytes = find(file);
      return {
        stat: async () => stat,
        read: async (buffer: Buffer, offset: number, length: number, position: number) => {
          if (file === twin && stops++ < 2) worker.phase.abort();
          return { bytesRead: bytes.copy(buffer, offset, position, position + length) };
        },
        close: async () => undefined,
      };
    },
    mkdir: async () => undefined,
    writeFile: async (file: string, text: string) => void held.set(file, Buffer.from(text)),
    rename: async (from: string, to: string) => {
      held.set(to, find(from));
      held.delete(from);
    },
    unlink: async (file: string) => void held.delete(file),
  };
  const worker = proofWorker(home, { files: files as unknown as CompressedProofFiles });
  worker.phase.noteReply(new Map(launches.map(({ launchId }) => [launchId, 'file'])));
  await worker.settle();
  assert.equal(launches.filter(({ record }) => JSON.parse(String(held.get(record))).provedAt).length, 500);
  assert.equal(worker.posts.at(-1)!.gauges['compressedProofCurrent:proved'], 502, 'a due record is not current');
  assert.deepEqual([worker.work().compressedProofDue, worker.work().compressedProofAborts], [502, 2]);
});

test.skipIf(!encode)('failed writes leave no temporary file, and five in a row end the phase', async () => {
  for (const failing of ['writeFile', 'rename'] as const) {
    const store = proofStore();
    const signed = Buffer.from(`${opening()}\n${'a'.repeat(200)}`);
    const launches = Array.from({ length: 7 }, () => store.launch(signed, encode!(signed)));
    let writes = 0;
    const worker = proofWorker(store.home, {
      hook: async (operation, _file, call) => {
        // The second write succeeds, so the row starts again after it.
        if (operation !== failing || ++writes === 2) return call();
        if (operation === 'writeFile') await call();
        throw Object.assign(new Error('refused'), { code: 'EPERM' });
      },
    });
    worker.note(...launches);
    await worker.settle();
    assert.equal(writes, 7, failing);
    assert.equal(worker.work()['compressedProofErrors:write'], 6, failing);
    assert.equal(launches.filter(read).length, 1, failing);
    assert.deepEqual(temporaries(store.folder), [], failing);
    worker.note(store.launch(signed, encode!(signed)));
    assert.equal(worker.timers.length, 0, 'an ended phase took a launch');
  }
});

test.skipIf(!encode)('a record that another window wrote before the rename stays', async () => {
  const store = proofStore();
  const signed = Buffer.from(`${opening()}\n${'a'.repeat(200)}`);
  const launch = store.launch(signed, encode!(signed));
  const other = proofWorker(store.home, { wall: Date.UTC(2026, 5, 2) });
  const worker = proofWorker(store.home, {
    wall: Date.UTC(2026, 5, 2) + 1,
    hook: async (operation, _file, call) => {
      if (operation === 'writeFile') {
        other.note(launch);
        await other.settle();
      }
      return call();
    },
  });
  worker.note(launch);
  await worker.settle();
  assert.equal(read(launch).provedAt, Date.UTC(2026, 5, 2));
  assert.deepEqual(temporaries(store.folder), []);
  assert.equal(worker.posts.at(-1)!.gauges['compressedProofCurrent:proved'], 1);
});

// Each held call resolves only after the abort, as a slow disk would.
test.skipIf(!encode)('an abort during any call ends the run, writes nothing and costs no try', async () => {
  const store = proofStore();
  const signed = Buffer.from(`${opening()}\n${'a'.repeat(200)}`);
  const launch = store.launch(signed, encode!(signed));
  const steps: Array<[Operation, string]> = [
    ['read', 'startup.json'],
    ['lstat', launch.twin],
    ['open', launch.record],
    ['open', launch.twin],
    ['stat', launch.twin],
    ['read', launch.twin],
    ['mkdir', store.folder],
    ['writeFile', '.tmp'],
  ];
  let held: { release: () => void; count: number } | null = null;
  let step: [Operation, string] | undefined;
  const worker = proofWorker(store.home, {
    hook: async (operation, file, call) => {
      const answered = call();
      await answered.catch(() => undefined);
      if (step && operation === step[0] && file.endsWith(step[1])) {
        step = undefined;
        await new Promise<void>((resolve) => (held = { release: resolve, count: worker.calls.length }));
      }
      return answered;
    },
  });
  worker.note(launch);
  for (const [index, wanted] of steps.entries()) {
    // Every second step stops through the idle rule.
    const name = wanted.join(' ');
    held = null;
    step = wanted;
    await vi.waitFor(() => {
      if (!held) worker.next();
      assert.ok(held, name);
    });
    const { release, count } = held as unknown as { release: () => void; count: number };
    if (index % 2) worker.state.idle = false;
    else worker.phase.abort();
    release();
    await vi.waitFor(() =>
      assert.ok(
        worker.timers.some(({ at }) => at === worker.clock.now + 500),
        name,
      ),
    );
    const after = worker.calls.slice(count).map(({ operation }) => operation);
    assert.deepEqual(after, wanted[0] === 'writeFile' ? ['unlink'] : [], `${name} went on after the abort`);
    worker.state.idle = true;
    assert.equal(read(launch), null, name);
  }
  assert.deepEqual(temporaries(store.folder), []);
  await worker.settle();
  assert.equal(read(launch).result, 'proved');
  assert.equal(worker.work().compressedProofAborts, steps.length);
  assert.deepEqual(counted(worker.work(), 'compressedProofErrors'), {});
});

test.skipIf(!encode)('the phase waits for an idle worker, yields after 50 ms and posts every 5 s', async () => {
  const store = proofStore();
  const signed = Buffer.from(`${opening()}\n${'a'.repeat(200)}`);
  const launches = Array.from({ length: 4 }, () => store.launch(signed, encode!(signed)));
  const worker = proofWorker(store.home, {
    hook: async (operation, _file, call) => {
      if (operation === 'mkdir') worker.clock.now += 30;
      return call();
    },
  });
  worker.phase.noteReply(new Map([['other', 'session']]));
  assert.equal(worker.timers.length, 0, 'a timer runs without a launch');
  assert.equal(worker.posts.length, 0, 'a worker without a launch posted counters');
  const stops = new Map(launches.map(({ launchId }) => [launchId, 'file']));
  worker.state.idle = false;
  worker.phase.noteReply(stops);
  worker.phase.noteReply(stops);
  stops.clear();
  for (let check = 0; check < 5; check++) worker.next();
  assert.equal(worker.calls.length, 0, 'the phase read a file beside other work');
  worker.state.idle = true;
  worker.next();
  await vi.waitFor(() =>
    assert.ok(
      worker.timers.some(({ at }) => at === worker.clock.now + 10),
      'no pause',
    ),
  );
  assert.equal(launches.filter(read).length, 2, 'a run did not end after 50 ms');
  await worker.settle();
  assert.equal(launches.filter(read).length, 4);
  assert.equal(worker.posts[0].gauges.compressedProofCandidates, 4);
  assert.equal(worker.work().compressedProofMs, 120);
  const gaps = worker.posts.slice(1).map((post, index) => post.at - worker.posts[index].at);
  assert.ok(gaps.length && gaps.every((gap) => gap >= 5_000), `posts after ${gaps.join(', ')} ms`);

  // A long-lived worker reads its records again after a day, and not before.
  const reads = () => worker.calls.filter(({ file }) => file === launches[0].record).length;
  const before = reads();
  worker.clock.now += DAY - 10_000;
  worker.phase.noteReply(new Map());
  assert.equal(worker.timers.length, 0, 'a record was read again within a day');
  worker.clock.now += 10_000;
  worker.clock.wall += 9 * DAY;
  worker.phase.noteReply(new Map());
  await worker.settle();
  assert.ok(reads() > before);
  for (const launch of launches) assert.equal(read(launch).provedAt, worker.clock.wall);
});

test.skipIf(!encode)('a disposed phase ends without a wait, and an error inside it ends it', async () => {
  const store = proofStore();
  const signed = Buffer.from(`${opening()}\n${'a'.repeat(200)}`);
  const launch = store.launch(signed, encode!(signed));
  let release: (() => void) | undefined;
  const worker = proofWorker(store.home, {
    hook: async (operation, _file, call) => {
      if (operation === 'lstat') await new Promise<void>((resolve) => (release = resolve));
      return call();
    },
  });
  worker.note(launch);
  worker.next();
  await vi.waitFor(() => assert.ok(release));
  const posts = worker.posts.length;
  worker.phase.dispose();
  assert.equal(worker.timers.length, 0);
  const calls = worker.calls.length;
  release!();
  await vi.waitFor(() => assert.equal(worker.running(), false));
  assert.deepEqual([worker.calls.length, worker.timers.length, worker.posts.length], [calls, 0, posts]);

  const broken = proofWorker(store.home, {
    idle: () => {
      throw new Error('broken');
    },
  });
  broken.note(launch);
  broken.next();
  await broken.settle();
  assert.equal(broken.work()['compressedProofErrors:internal'], 1);

  // Without a decoder each launch takes one try.
  const without = proofWorker(store.home, { decoder: () => null });
  without.note(launch);
  await without.settle();
  assert.equal(without.work()['compressedProofErrors:decoder'], 1);
});
