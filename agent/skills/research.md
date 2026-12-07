---
name: research
description: Look things up on the web and answer with sources: facts, prices, specs, how-tos, comparisons, current events, documentation for a library or product
---
# Research

1. Search with specific words (product names, model numbers, error text in quotes). `web_search` returns snippets:
   don't answer from a snippet alone when it matters; `web_fetch` the best one or two pages and read them.
2. Prefer primary sources: the maker's site or docs, official release notes, government pages, the paper itself.
   Use forums for workarounds, not facts.
3. Check dates. For anything that changes (prices, versions, laws, schedules), say when the source was published
   or updated, and prefer the newest.
4. Two sources for any number or claim John will act on. If they disagree, say so and say which you trust and why.
5. For a long research job (many pages), use the task tool: give the helper the exact question and ask for
   findings with URLs; then check the key claims yourself.
6. Answer first, then the sources as plain URLs. Say what you couldn't confirm. Never fill a gap with a guess
   presented as fact.

Documentation for code: fetch the official docs page for the exact version in use (check package.json,
requirements, or `pip show` / `npm ls` first).
