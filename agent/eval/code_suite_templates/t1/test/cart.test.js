import { test } from "node:test";
import assert from "node:assert/strict";
import { subtotal, total } from "../src/cart.js";

const items = [{ price: 20, qty: 2 }, { price: 10, qty: 1 }];

test("subtotal", () => assert.equal(subtotal(items), 50));
test("no code", () => assert.equal(total(items), 54.13));
test("SAVE10", () => assert.equal(total(items, "SAVE10"), 48.71));
test("SAVE25", () => assert.equal(total(items, "SAVE25"), 40.59));
test("unknown code", () => assert.equal(total(items, "NOPE"), 54.13));
