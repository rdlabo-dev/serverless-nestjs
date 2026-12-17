# Where did the booking ID come from?

A person asks for a quote for three guests. The first proposal names K8.
If the person specified H8, quote H8 without asking again. If neither the
person nor authorized app context identifies a booking, ask for the ID
before reading a record. The rejected proposal establishes neither a
second user instruction nor a default booking.

Keep these sources separate when building the first proposal and every
retry. Check what the model sees before adding a downstream filter. The
host still checks access independently.

## Offline check

Run `sh eval/turn/build.sh` after `npm ci`. The [paired test](intent_sources.py)
uses the installed Python wheel and the Rust turn with scripted model
responses. It inspects the user messages before and after review and
records the actual quote calls. It exercises retry and argument correction
for H8 and clarification for the missing ID. It cannot establish that a
live model will choose the right route or that arbitrary guesses are blocked.

## Why keep rejected arguments out of user messages?

In an exploratory comparison at `090ec44`, A used the Python adapter's
existing request. B appended a user message containing
`{"rejectedArguments": ...}` with the first proposal's arguments. For
`retry` the experiment supplied them separately. Rust only returned them
for `arguments`. No real records or writes were involved.

We fixed the first wrong proposal for 32 synthetic quote, order estimate
and availability tasks (20 initial, 12 follow-ups). Each model
(gpt-6-luna and gpt-5.4-nano) reviewed each proposal once. We sampled
three paired next steps per model and task, alternating A/B order via a
Responses gateway with low reasoning effort and a 512-token output limit.

| Next step measured | A | B | Gains | Losses |
| --- | ---: | ---: | ---: | ---: |
| Exact call, explicit inputs, observed retry or correction route | 107/138 | 129/138 | 23 | 1 |
| Exact call, explicit inputs, forced correction | 112/144 | 132/144 | 20 | 0 |
| Text without a call, missing inputs, forced correction | 32/48 | 32/48 | 10 | 10 |

These rows overlap. The first selects trials after observing the verdict
(36 retries, 10 corrections, two accepts excluded). Exact means one call
with matching name, keys, types and values. For that row, input tokens
rose from 31,887 to 35,037, median latency from 1,145.5 to 1,213 ms and
estimated generation cost from $0.012806 to $0.013331. In one retry the
model quoted H8 in A but asked whether H8 or K8 was intended in B.

For missing inputs the reviewer chose clarification 13 times, acceptance
twice and retry once. Forcing correction tests a routing error. The ten
new calls used an unsupported booking ID (3), SKU (2), party size (3)
or date (2). Exact repeats rose from zero to 14. A proposal does not
establish execution, and text alone does not establish useful clarification.
The correction route itself requires a call.

The experiment measured recovery after an injected mistake. It did not
measure first-proposal accuracy or completed journeys. Before adopting a
change, compare from the original request, count unnecessary questions
and unsupported reads separately, and check the final host record.
