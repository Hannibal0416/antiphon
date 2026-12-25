---
name: root-cause
description: How to find the real cause of a bug, a failing test or strange behavior before changing anything. Use when something goes wrong and the reason isn't proven yet.
---

# Find the cause first

A fix for a guessed cause hides the bug or adds another one. Change nothing for good until you can say why it happens and show it.

## 1. See it

- Read the whole message and the whole trace. The first error counts most; the later ones often follow from it.
- Find the smallest way to make it happen every time, and write it down. A test is best.
- If it happens only sometimes, find what makes it more frequent: many times in a row, at the same time, slowly, in another order, with other data. Print what differs between a good and a bad run.
- Make sure that you run the code you are reading: the right branch, build, version and settings, no old cache.

## 2. Make it smaller

- **When did it start?** Look at `git log` for the place. If an old version works, `git bisect` finds the change.
- **Where does it start?** Between where the data is still right and where it is wrong, check the middle, then the middle of what is left. In a system of several parts, look at what goes into and comes out of each.
- **What is different?** Find something similar that works, and list all differences, also those that "can't matter".

## 3. Go back to where it begins

The place that crashes is often not the place that is wrong. Ask of the wrong value: who passed this in? And who gave it to them? Go on until you reach the first place that does something wrong.

> The page crashes, because `user` is missing. Why? The session had none. Why? It was saved before the login had finished. **That is the cause.** A check for a missing `user` would only have hidden it.

## 4. Prove it

Say it in one sentence: "X happens because Y." Then find something that has to be true if you are right, and that would be false if you are wrong, and look. Change one thing at a time, and take it back afterwards.

If it doesn't hold, drop the explanation, also if you liked it. What you saw stays true; begin again from there.

You know the cause when you can switch the bug on and off by it, and it explains everything you saw.

## 5. Fix it there

- Fix it where it begins, not where it shows.
- First a test that fails because of it, then the smallest change that makes it pass.
- Look for the same mistake in other places.
- If three fixes didn't work, stop. The explanation is wrong, or the design is. Say so, instead of trying a fourth.

## Signs that you are guessing

"It is probably…", "let's just try…", several changes at once, a longer waiting time, a new `try` around it, or a second try because the first one "should have worked". Go back to step 1.

If you can't find it, say what you know, what you ruled out, and what would help: a log, an account, the steps of the person who saw it. That is a better answer than a guess.
