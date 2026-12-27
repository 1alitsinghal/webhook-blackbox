# One-minute walkthrough

Play [the actual terminal capture](evidence/v0.1.0/demo.cast) with asciinema play or read [the transcript](evidence/v0.1.0/terminal.txt). The capture runs at original speed. Pause on each row for this roughly 50-second narration.

**0 to 12 seconds** · I started with a question from Humraahi. A worker sends an order event and gets no reply. Is it safe to try again? Look at the first two rows.

**12 to 25 seconds** · I let PostgreSQL commit, then withheld the acknowledgement. The sender timed out. Its retry got a 200. Now look across at the naive receiver. It applied the same delivery twice.

**25 to 40 seconds** · I repeated the fault with a receipt stored in the same transaction as the effect. The retry used the original key. PostgreSQL let one insert win and the receiver returned its stored receipt. The effect count stayed at one.

**40 to 55 seconds** · Finally I suppressed the first request. Same timeout, zero effects at that point. That's the ambiguity. A worker lease protects my journal. Only a cooperating receiver can protect its own write.
