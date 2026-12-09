00:00 **Mira:** Thanks for joining. Today I'm walking through the alert-triage agent we have been running for a month.
00:03 **Mira:** The problem is simple to state: too many alerts, and most of them need the same three lookups before anyone can decide anything.
00:06 **Mira:** So here is the tool loop. The model gets the alert, picks a tool, reads the result, and decides whether it has enough to write a summary.
00:09 **Dev:** How many tool calls does it usually make?
00:10 **Mira:** Two or three. We cap it at six, and anything that hits the cap goes straight to a person.
00:12 **Mira:** Now the failure cases. The first week it kept re-running the same lookup when a tool returned nothing.
00:15 **Mira:** The fix was a guardrail outside the model: an empty result is passed back with a plain note saying so, and a repeated call is refused.
00:17 **Dev:** Nice. That is the part I would copy first.
