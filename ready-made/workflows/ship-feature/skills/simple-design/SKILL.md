---
name: simple-design
description: How to split code into parts that are easy to use, test and change. Use when designing, planning, refactoring or reviewing code, in any language.
---

# Simple design

Good code lets the next person change one thing without having to understand everything. The project's own rules and patterns come first; this is for what they leave open.

## A small outside, a lot inside

A part is worth having if it is much easier to use than to write. Its users should learn little and get a lot.

- **One call does the whole job.** If callers have to call three functions in the right order, make it one.
- **Hide what may change:** how things are stored, formats, repeats, caches, which service is used.
- **Give back what callers think in,** such as an order or a price, not a database row or the answer of a service.
- **Deal with errors inside** if you can. Pass on only those a caller can do something about.
- **No options without a caller who needs them.** Choose what is right for nearly everyone.

```ts
// Every caller has to know the key, the table and the order of things.
const row = cache.get(`user:${id}`) ?? (await db.query('select * from users where id = ?', [id]));

// Callers know nothing, so all of that can change.
const user = await users.find(id);
```

## Each thing in one place

- Split by what a part **knows**, not by what happens first and next. If reading, checking and saving a file are three parts, all three know its format, and a new field changes them all.
- One rule, one place. If the tax is worked out in the cart and on the bill, they will differ one day.
- But two pieces of code that only look alike today are not the same rule. Wait for the third before you share it.

## Leave it out

- Functions, classes and files that only pass a call on.
- An interface with one implementation, a setting nobody sets, a base class for later.
- Handling of cases that can't happen.
- A new library for a few lines, or a second one for what the project has already.

The least that does what is needed now is also the easiest to extend later.

## Clear to read

- Names say what something is or does, in the words of the project. If you can't find one, it probably does two things.
- The normal case runs straight down. Deal with exceptions first and leave.
- Make wrong states impossible where the language can: one status with three values, not three switches.
- A comment says why, not what. If it has to say what, change the code.

## In code that is there already

Do it as the code around it does, also if you would have chosen something else. Improve what you have to touch anyway. Keep a change of structure apart from a change of behavior, so that each can be checked by itself.

## Is it good?

- Can you say in one sentence what the part does, without "and"?
- Could you write its inside anew, and no caller would notice?
- Can you test it without replacing its own pieces?
- How many files does the most likely next change touch?
