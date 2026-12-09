This talk is about retrieval over a wiki that grew for ten years without anyone agreeing on a structure. Some pages are one long paragraph, some are nested bullet lists six levels deep, and a surprising number are a single table.

We started by chunking on a fixed number of tokens and the results were poor: answers would begin half-way through a procedure. Splitting on headings, and carrying the page title and the heading trail along with each chunk, fixed most of that.

Hybrid search came next. Keyword search finds the exact error code; embeddings find the page that describes the same problem in different words. We run both and merge the lists.

The last step, and the one that mattered most, was re-ranking the merged list with a small model before anything reaches the prompt. Swapping the embedding model moved our scores a little. Adding the re-ranker moved them a lot.
