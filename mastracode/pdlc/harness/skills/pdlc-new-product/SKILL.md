---
name: pdlc-new-product
description: Add a new product to the current value stream. Use when the PM wants to add, create, or start a new product — never a discovery or opportunity, a whole new product bundle.
---

# pdlc-new-product

Adding a product touches `products/index.md` — a root-bundle file — so it is stream-scope, not product-scope. It requires the all-products session (root mount); it never bypasses that confinement.

## From a product mount

If this session is mounted inside a single product, explain why and offer the switch instead of attempting the write:

> Adding a product needs the all-products session — this one is scoped to just this product. Switch to the all-products view (the ⌂ entry in the switcher, or `pdlc --mount .` from the value stream's folder) and ask again from there.

Do not attempt `kb_add_product` from here — it will refuse anyway, but the PM shouldn't have to wait for that round trip when the answer is already known.

## From the root (all-products) mount

1. Ask for the product's name and one sentence describing it — nothing more. No vision, no target customers here; those are `pdlc-init`'s (b) step, run later inside the new product's own session.
2. Call `kb_add_product` with `productName` and `productDesc` exactly as given — never paraphrase or expand what the PM said.
3. Report back in the tool's own PM-language result. On success, mention the new product is ready for its own session (mounts are immutable; this session stays on the all-products view).

## Guardrails

- Never touch `.pdlc/` or any config file — this skill's only tool call is `kb_add_product`.
- Never invent the one-sentence description if the PM doesn't give one — ask again rather than filling it in yourself.
