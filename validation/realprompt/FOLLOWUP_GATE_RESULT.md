# v0.8.8 strict gate in follow-ups: result (not kept)

## Why

In the hook-against-baseline campaign (`../followup/RESULT3.md`), the hook's saving was in turn 1. In turn 2 it attached source in three serialwrap follow-ups that name no code, because ordinary words in them ("daemon", "server", "request", "device") are file stems there. Those three tasks cost 9% to 34% more in turn 2. A list of generic stems was tried before and lost useful attachments on the holdout (`HINT_PRECISION_RESULT.md`).

## Tried

Only in a follow-up (files already seen), a file stem or symbol counts as named only if the prompt writes it as code: in backticks, CamelCase or snake_case, with a digit, followed by a file extension or a call, or as part of a path. A new conversation is unchanged.

Replayed on the campaign's follow-ups (the files each task's first turn read in repetition 1 as seen files), it stopped all three attachments and changed nothing else.

## Real prompts

Scored with the hook's settings (`--hook --strict --session drop`, hints off as shipped since v0.8.7). Developed on dev; the change was then scored once on the holdout, baseline and change together (`holdout-log.jsonl`).

| | Dev (309 prompts) | Holdout (156 prompts) |
|---|---|---|
| Attachments stopped | 4, all follow-ups | 4, all follow-ups |
| Of those, with a file the turn newly needed | 0 | 1 |
| hitNew | 2.9% → 2.9% | 6.4% → 5.8%, −0.6 pts [−1.9, 0.0] |
| Attached characters | −12.6% | −14.4% |

## Reading

**Not kept.** The holdout lost a useful attachment, so it did not confirm the change. The attachments it stopped were useful about as often as the hook's attachments in general (1 of 4, against 24% precision on the holdout): the rule attaches less, but it does not tell useless follow-up attachments from useful ones. The strict gate is unchanged.

The campaign's three leaks come from follow-ups written to name no code. In this developer's real follow-ups, a plain word that matches a file stem points at that file about as often as any other attachment.

## Limits

- One developer's sessions; the label is what the agent touched.
- Four attachments changed on each split: the difference rests on one prompt.
