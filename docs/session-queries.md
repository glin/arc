# Session queries

Use this guide when changing query grammar, identity selection, or matching. [Saved filters and views](rail-and-navigation.md#saved-filters) apply these queries to session list sections. [Content search](session-history.md#search) owns timeline search results.

## Session query syntax

`domain/session-query.ts` owns parsing, caret tokens, and matching. `view/session-query.ts` owns notes and label suggestions.

Enter queries in the session list's filter box. Outside content search, bare words match title substrings.

| Term             | Matches                                        |
| ---------------- | ---------------------------------------------- |
| `agent:codex`    | Sessions whose agent name contains `codex`     |
| `title:timeline` | Sessions whose title contains `timeline`       |
| `label:release`  | Sessions carrying the complete label `release` |

Title and agent matching ignore case. Label matching ignores case using the reader's locale. Labels match the complete stored list, including names folded out of a card. Empty `agent:`, `title:`, and `label:` values add no term.

Combine ordinary terms with spaces to require every term. Prefix a term with `-` to exclude its matches. This query keeps Codex sessions containing `timeline` in their title without the `release` label:

```text
agent:codex timeline -label:release
```

Enclose values containing spaces in double quotes. Double a quote inside a quoted value to match a literal quote:

```text
label:"release 0.4"
title:"say ""hi"""
```

A quote before a leading `-`, `id:`, or `session:` keeps it literal. Quoting only an identity value retains selection, as in `session:"one"`. Other recognized prefixes still apply inside quotes. Lone `-` and unquoted words starting `--` add no term.

### Status

`IS_VALUES` and `plainTermHolds` in `domain/session-query.ts` own status terms and matching. Unknown or incomplete values add no term.

| Term         | Matches                                                              |
| ------------ | -------------------------------------------------------------------- |
| `is:input`   | Sessions that need input. `is:waiting` and `is:blocked` are aliases. |
| `is:unread`  | Sessions with unread activity                                        |
| `is:read`    | Sessions marked read                                                 |
| `is:running` | Sessions running main agent work, subagents, or a background command |

Unknown read state matches neither `is:read` nor `is:unread`, including negations.

`is:archived` selects archived sessions. `is:agentrun` selects agent runs. Neither term depends on which group displays the row. In the panel, `is:agentrun` excludes a non-archived session when it has a pin or label. See [the session list](rail-and-navigation.md#session-list). CLI listings and export use the recorded classification, so pins and labels do not change their answer.

`is:warm` checks the prompt-cache lifetime against the browser clock, including for archived sessions and agent runs. `is:active` matches exactly what `active:1h` matches. `is:needsyou` requires `is:active` and either unread or Needs input. [Status projection](rail-and-navigation.md#read-and-status-state) explains how rows get these states.

### Recency

`active:` keeps sessions with a warm prompt cache or recorded activity inside a window that ends at the browser clock. Write a positive whole number followed by `h` for hours or `d` for days, or write `today`. A day is 24 hours. `today` starts at local midnight, on every day length. Values ignore case. `parseActiveWindow` and `activeWindowHolds` in `domain/session-query.ts` own the grammar and the match. Like `is:warm`, `active:` keeps archived sessions and agent runs.

This query keeps sessions labelled `release` that were active in the last 6 hours:

```text
active:6h label:release
```

An empty `active:` adds no term. Any other value that names no window, including a quoted value, stays visible, empties results, and receives correction guidance.

### Session identity

`id:<ID>` and `session:<ID>` select native Claude or Codex identities. Qualify with `claude:` or `codex:` before the ID. Provider names ignore case. IDs preserve case. Paths provide no aliases.

Exact IDs win, including short IDs. Canonical 36-character UUIDs match exactly. Otherwise, values of at least eight characters expand across the complete scoped catalog. Shorter values match exactly. Unknown IDs match nothing. Duplicate source files retain rows but count as one provider identity.

A session can match any positive `id:` term, even when terms for other fields separate them. Adjacent positive `OR` chains that contain `id:` join that same group of alternatives. A standalone `session:` term or a separate group of `session:` alternatives is an additional requirement. A match on a negative selector excludes the session regardless of positive terms. Resolve prefixes across archived and hidden sessions before applying other filters. An ambiguous-prefix note counts distinct sessions.

Incomplete or unavailable discovery suspends unresolved prefixes, including negative selectors, without rewriting the query. Matching resumes after discovery completes. Exact-only queries retain ordinary matching and coverage.

Uppercase unquoted `OR` joins adjacent positive identity selectors. `label:arc session:claude:one OR session:codex:two` requires the label and either identity. A session must also match each separate group and other term. Repeating an alternative never duplicates a row. Bare `OR` without adjacent selectors, quoted `OR`, and lowercase `or` match as text. Content search uses the same identity rules.

An empty or malformed selector yields no results, even when negated. An `OR` chain also yields no results when it has a dangling or repeated `OR`, combines different fields, or includes a negated selector. The box shows how to correct the query. Show settings still govern the visibility of archived sessions and agent runs.

### Numeric comparisons

Use `cost:>5.43` or `cost:<5.43` to compare recorded USD cost. Use `cache-expiry:>0` or `cache-expiry:<3` to compare lifetime primary-session cache-expiry counts.

Write `>` or `<` immediately before a non-negative whole or decimal number, without spaces. Comparisons exclude equality. Currency symbols, signed numbers, exponents, and quoted comparisons are invalid. `NUMERIC_COMPARISON_VALUE` in `domain/session-query.ts` owns this grammar.

This query keeps sessions labelled `release` with cost above $5.43 and fewer than three cache expiries:

```text
label:release cost:>5.43 cache-expiry:<3
```

Exact values match their strict comparison. Missing cost and unavailable or unindexed cache facts match neither. Lower bounds match `>` only when their known amount exceeds the threshold. They never match `<`, because unknown amounts or unclassified request pairs can increase the value. Negation keeps everything the positive comparison drops, including missing values and lower bounds. Invalid numeric terms remain visible, empty results, and receive correction guidance.

`sessionCacheFactsBySession` in `projectspend.ts` supplies indexed cache facts. Matching reads the session row without scanning requests. Cards display no cache-expiry figure.
