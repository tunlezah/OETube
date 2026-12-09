# Transcript

Tidied by hand from the meeting recording. Times are approximate.

### Scope

[00:00:00] Welcome. This is a summary of two weeks spent attacking our own assistant, with permission, on a copy of production.

[00:00:04] The rules of engagement were short: no real customer data, no denial of service, and every finding goes into the tracker before it is discussed anywhere else.

### What got through

[00:00:08] The most reliable route in was indirect prompt injection. We hid instructions in a document, asked the assistant to summarise it, and watched it follow them.

[00:00:12] It worked with *white-on-white text*, with comments in a spreadsheet, and with a file name.

### What held

[00:00:15] Three mitigations held up. Tool calls that change anything now need a confirmation the model cannot give itself.

[00:00:18] Retrieved text is marked as data, and the system prompt says what that marking means.

[00:00:20] And we log every tool call with the document that was in context, which is what made the write-up possible.
