---
name: test-first
description: How to write tests that prove something, before the code they are for. Use when building or changing behavior, fixing a bug, or writing or judging tests, in any language.
---

# Test first

A test that you never saw fail proves nothing: it may check the wrong thing, or nothing at all. So the test comes before the code, one piece of behavior at a time.

## The circle

1. **Write one test** for the next piece of behavior, as if the code were there already. If that is hard, the code would be hard to use: change its shape now, while that costs nothing.
2. **Run it and see it fail**, because the behavior is missing. A typing mistake or a missing import doesn't count. If it passes at once, the behavior is there already or the test is too weak. Find out which.
3. **Write the least code** that makes it pass. Nothing for later.
4. **Run it again**, with the tests around it.
5. **Tidy up** names and repeats, while everything stays green. Then take the next piece.

If you wrote the code first by mistake, take the new part out for a moment and see the test fail without it.

**For a bug,** the first test does what the person did who found it, and fails in the same way.

**For a refactoring,** nothing new may fail. Run the tests before and after each step. If the code has too few tests, first add some that pass on the code as it is.

**Not worth a test:** settings, texts, generated code, and what the compiler checks already. Run it once and look instead.

## What makes a test good

| Rule | Instead of |
|---|---|
| Name the behavior: "refuses an expired code" | "test 2", "calls checkCode" |
| Go in where callers and users do: a function others use, a route, a button | Private functions and inner state |
| Check what comes out: the result, what is shown, saved or sent | Which inner function was called, and how often |
| One reason to fail | Five things in one test |
| Write the expected value down: `90` | Working it out in the same way as the code: `100 - 100 * rate` |
| Replace only what is outside: network, clock, payments, chance | Replacing the project's own parts, so that only the replacements are tested |
| Set up what it needs itself | Counting on another test, on the order, or on today's date |
| Wait for the thing to happen | Sleeping for two seconds |

Ask of each test: which mistake in the code would make it fail? If you can't name one, delete the test.

## What to try besides the normal case

Nothing, one, many, and one too many. Empty and very long text, and other alphabets. Zero and less than zero. The same thing twice. Two at the same time. Not allowed. Not reachable, slow, or stopped halfway. Choose those that can happen here.

## Don't

- Don't loosen, skip or delete a test to get everything green. If the test is wrong, say why, and what it should check.
- Don't add functions to the code that only tests use.
- Don't call real services. Make a test fail if it tries to.
- Don't say it works before you ran it. Give the command and what came out.
