# Evidence: the "new frond?" suggestion on spliced data

Aggregates only. No prompt text, no session ids, no file paths from the data. This is the measurement behind turning the suggestion off by default (`docs/decisions.md`, 2026-12-11). The data is not in the repo.

## Provenance

| | |
|---|---|
| Run date | 2026-12-03 (14:50 to 15:19 UTC) |
| Source commit | `2b1b856` (shipped router, shipped config, `new` bar 0.88, `stray` bar 0.603, `return` always shown) |
| Data | 6 real Claude Code sessions, scrubbed and spliced into 250 streams: 36,964 turns, 36,914 of them scored |
| Labels | structural: the splicer knows where it joined streams, so the true class of each turn comes from the splice, not from a human |
| Distinct prompts | 295 in total; the streams repeat them in many splices |
| Bun | 1.4.4 |

Command (the replay calls the repo's own `replay()` and `decide()`, the same code as `fern route --replay`):

```
bun run rerun_all.ts <streams.jsonl> <output folder>
```

`rerun_all.ts` and the follow-up harnesses (`strict_cue_rerun.ts`, `gap_cue_rerun.ts`) are local scripts outside this repo that emit ids and tags only. The stricter-cue rerun with the shipped rule matches the replay row for row.

## Result: the suggestion as shipped (bar 0.88)

| | shown | correct | false | precision | recall | F1 | false per 100 turns |
|---|---:|---:|---:|---:|---:|---:|---:|
| `new` | 276 | 29 | 247 | 0.105 | 0.039 | 0.057 | 0.67 |
| `stray` (for comparison) | 514 | 455 | 59 | 0.885 | 0.532 | 0.665 | 0.16 |

- 216 of the 276 `new` suggestions come from a cue phrase (precision 0.10); 60 come from file divergence (precision 0.12).
- The four cue phrases are "switching to", "let's switch to", "new topic" and "moving on to", matched as plain lower-cased substrings. The cue rule alone fired 632 times and was right 32 times (0.051).
- On the six sessions, `new` was shown 3.9, 5.3, 0.7, 0.5, 0.3 and 0.3 times per 100 turns. Per 148-turn stream: about 1.1 (maximum 3); 42 of 250 streams had none.

## The false ones are few distinct prompts

The 247 false `new` suggestions come from only **29 distinct prompts**, out of 295. Six of them make up 211 of the 247 (85%); the ten most repeated make up 91%. About 9.8% of the distinct prompts ever produced a false `new`. So the per-100-turn rates are inflated by repetition: quote them as spliced-data rates, not as rates a user would see.

| label | false shown | share | rule that fired | confidence |
|---|---:|---:|---|---|
| P1 | 62 | 25% | cue phrase "switching to" | 0.95 |
| P2 | 37 | 15% | cue phrase "moving on to" | 0.95 |
| P3 | 34 | 14% | cue phrase "moving on to" | 0.95 |
| P4 | 29 | 12% | cue phrase "moving on to" | 0.95 |
| P5 | 25 | 10% | no frond match, file divergence | 0.881 to 0.95 |
| P6 | 24 | 10% | no frond match, file divergence | 0.884 to 0.95 |

In every case the turn was unchanged from the original session text (no phrase added by the splicer) and named a file. The true class was `continue` for P1 to P4 (all but 3 of 162 turns) and `return` or `continue` for P5 and P6. The cue prompts are ordinary prompts that happen to contain the phrase: 54 distinct prompts contain a new-cue phrase and account for 755 turns.

## Options

| option | shown | correct | false | precision | recall | false per 100 turns |
|---|---:|---:|---:|---:|---:|---:|
| (a) `new` suggestions off | 0 | 0 | 0 | n/a | 0 | 0.00 |
| (b) bar 0.5 | 554 | 39 | 515 | 0.070 | 0.052 | 1.40 |
| (b) bar 0.8 | 299 | 30 | 269 | 0.100 | 0.040 | 0.73 |
| (c) as shipped, bar 0.88 | 276 | 29 | 247 | 0.105 | 0.039 | 0.67 |
| (b) bar 0.915 | 247 | 28 | 219 | 0.113 | 0.037 | 0.59 |
| (b) bar 0.95 (the cap) | 231 | 25 | 206 | 0.108 | 0.033 | 0.56 |

A stricter bar does not help: precision stays between 0.055 and 0.113 at every bar, because most false suggestions carry the maximum confidence (0.95). No bar above 0.95 shows anything.

## Cue changes tried (not shipped; cues are unchanged)

| cue rule | `new` shown | correct | precision | recall |
|---|---:|---:|---:|---:|
| shipped (substring) | 276 | 29 | 0.105 | 0.039 |
| whole word only | 276 | 29 | 0.105 | 0.039 |
| whole word at the start of a sentence, or of the prompt | 0 | 0 | 0 | 0 |
| at the start, one lead-in word allowed | 67 | 22 | 0.328 | 0.029 |
| plus a minimum similarity gap of 0.30 / 0.20 / 0.15 | 288 / 289 / 289 | 29 | 0.101 / 0.100 / 0.100 | 0.039 |

The "lead-in word" rule lifts precision to 0.33 but its stricter forms also removed the working `stray` suggestions (`stray` precision fell from 0.885 to 0.000 under the sentence-start and lead-in rules), so it is not a safe change on this data.

## Caveats

- One developer, six sessions, 295 distinct prompts, spliced: the seams are synthetic and easier than real ones. Real users may type a cue phrase on purpose, in which case the cue rule would be more precise than here.
- The false-alarm rate on natural flow (no splicing) was not measured.
- Router state in the replay follows the router's own decisions; in the product the user decides, so behaviour after the first accepted or ignored suggestion differs.
- No user cost of a missed topic switch was measured. The recommendation weighs 4% recall against 0.67 false suggestions per 100 turns.

## The other figures: do not confuse them

`bench/results/day30-report.md` quotes precision 0.87 and recall 0.41 for `new`. That is a **stratified sample of 471 turns chosen to over-represent topic changes** (not the natural mix), so its precision and recall are not comparable to the full-stream figures above. Both are on spliced data.
