----------------------------- MODULE RemoteChat -----------------------------
(***************************************************************************)
(* How a message from a chat app reaches a chat in VS Code, when several   *)
(* windows share one remote chat and each of them can close at any moment. *)
(* The code is in libs/core/src/remote: ledger.ts, router.ts and desk.ts.  *)
(*                                                                         *)
(* All windows share one record, the ledger. Nobody writes over it: a      *)
(* window reads version n and creates version n+1, which only one window   *)
(* can do. With Cas = FALSE they write over it, and TLC shows what breaks. *)
(*                                                                         *)
(* Any window may act as the router at any time. In the code a lease lets  *)
(* only one do it, but a slow window can go on after it lost the lease.    *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Windows,     \* each has one chat, which has the same name
          Script,      \* what the user may write, as a set of sequences
          MaxCrashes,  \* how often windows close or reload in all
          MaxCloses,   \* how often a chat is closed in a window that stays
          Cas,         \* FALSE: the ledger is written over
          HoldForNew,  \* FALSE: after /newchat, messages still go to the old chat until the new one is there
          TellFirst,   \* FALSE: a notice is ticked off before it is posted
          MaxFails,    \* how often a new chat can't be opened
          MaxAsks,     \* how often an agent asks the user something
          LateStart,   \* TRUE: at the start no window knows of the others yet, as after VS Code was restarted
          Learns,      \* FALSE: a pick doesn't learn the lasting id that a new chat gets with its first message
          FreesFailed, \* FALSE: when a chat can't be opened, messages go on waiting for it
          Ties,        \* FALSE: a message isn't tied to the chat that is being opened when it is written
          Waits,       \* FALSE: "the only chat there is" counts before all windows had the time to show up
          SaysHow      \* FALSE: each question says that a plain message answers it, also one of a chat that isn't picked

None == <<"none">>
Ask == <<"ask">>              \* nothing is picked, and only the user can change that
Opening(m) == <<"opening", m>>  \* message m was /newchat or /newcode, and its chat is not open yet
New(w, m) == <<"new", w, m>>    \* the chat that is opened in window w for message m
(* A pick: the chat, which opening of its window it was seen in, and whether its lasting id is known. *)
Pick(c, g, k) == <<"chat", c, g, k>>
Chats == Windows \cup {New(w, m) : w \in Windows, m \in 1..3}

VARIABLES script,      \* what the user writes, chosen at the start
          written,     \* how much of it was written
          ledger,      \* the shared record
          local,       \* per window: what it read as the router, or nothing
          up, gen,     \* per window: whether it is open, and which opening of it this is
          open,        \* per window: the chats open in it. A reload brings back the ones from before
          hand,        \* per window: the messages that it took, in memory only
          named,       \* the chats with a lasting id, by which they are known after a reload. A new one has none yet
          shown,       \* the windows that the others know of
          asks,        \* the questions that wait: [c, plain]. plain: it says that a plain message answers it
          crashes, closes, fails, askedN,
          \* What happened, only to check it:
          typed,       \* the messages typed into each chat, in order
          told,        \* the messages the user got an answer or a notice about
          asked,       \* the messages the user was asked to pick a chat for
          alone,       \* the chats that were the only one, when a message came and nothing was picked
          finished,    \* the chats that answered a message
          wrong,       \* chats that answered, are open, and were still called closed
          means,       \* per message: the chat whose question it answers, as the user was told to do it
          went         \* per /newchat and /newcode: the chat that it leads to, or none if it only got an answer

more == <<named, shown, asks, fails, askedN, finished, wrong, means, went>>
vars == <<script, written, ledger, local, up, gen, open, hand, crashes, closes, typed, told, asked, alone, more>>

Msgs == 1..Len(script)
IsText(m) == script[m] = <<"text">>
Where(c) == IF c \in Windows THEN c ELSE c[2]

(* letters: [m, win, gen, chat, state, make], state is sent or taken. make: for /newcode, the window win still has to   *)
(* open the project, whose window gets the letter then.  tells: what still has to be posted.                           *)
(* kept: [m, to]. to is the message for which a chat was being opened when m was written, or 0. A message with one goes *)
(* there whatever is picked since. The others wait for a pick.                                                          *)
Empty == [n |-> 0, next |-> 1, kept |-> <<>>, pick |-> None, letters |-> {}, tells |-> {}]

Init == /\ script \in Script
        /\ written = 0
        /\ ledger = Empty
        /\ local = [w \in Windows |-> <<>>]
        /\ up = [w \in Windows |-> TRUE]
        /\ gen = [w \in Windows |-> 0]
        /\ open = [w \in Windows |-> {w}]
        /\ hand = [w \in Windows |-> <<>>]
        /\ crashes = 0 /\ closes = 0
        /\ typed = [c \in Chats |-> <<>>]
        /\ told = {} /\ asked = {} /\ alone = {}
        /\ named = Windows
        /\ shown = IF LateStart THEN {} ELSE Windows
        /\ asks = {} /\ fails = 0 /\ askedN = 0
        /\ finished = {} /\ wrong = {}
        /\ means = [m \in 1..3 |-> None]
        /\ went = [m \in 1..3 |-> None]

IsLoose(k) == k.to = 0
Loose(s) == SelectSeq(s.kept, IsLoose)
Ms(q) == {q[i].m : i \in 1..Len(q)}

-----------------------------------------------------------------------------
(* The user, and what goes wrong. *)

Write == /\ written < Len(script)
         /\ written' = written + 1
         \* It answers a question that said so, if nothing else that the user wrote was still on its way then.
         /\ LET q == {x \in asks : x.plain}
            IN means' = IF script[written + 1] = <<"text">> /\ q # {} /\ ledger.next = written + 1
                        THEN [means EXCEPT ![written + 1] = (CHOOSE x \in q : TRUE).c] ELSE means
         /\ UNCHANGED <<script, ledger, local, up, gen, open, hand, crashes, closes, typed, told, asked, alone>>
         /\ UNCHANGED <<named, shown, asks, fails, askedN, finished, wrong, went>>

Crash(w) == /\ up[w] /\ crashes < MaxCrashes
            /\ up' = [up EXCEPT ![w] = FALSE]
            /\ local' = [local EXCEPT ![w] = <<>>]
            /\ hand' = [hand EXCEPT ![w] = <<>>]
            /\ crashes' = crashes + 1
            \* A chat in which nothing was said yet doesn't come back after a reload.
            /\ open' = [open EXCEPT ![w] = @ \cap named]
            /\ shown' = shown \ {w}
            /\ asks' = {q \in asks : Where(q.c) # w}
            /\ UNCHANGED <<script, written, ledger, gen, closes, typed, told, asked, alone>>
            /\ UNCHANGED <<named, fails, askedN, finished, wrong, means, went>>

Start(w) == /\ ~up[w]
            /\ up' = [up EXCEPT ![w] = TRUE]
            /\ gen' = [gen EXCEPT ![w] = @ + 1]
            /\ UNCHANGED <<script, written, ledger, local, open, hand, crashes, closes, typed, told, asked, alone, more>>

(* The other windows get to know of it, some seconds later. *)
Show(w) == /\ up[w] /\ w \notin shown
           /\ shown' = shown \cup {w}
           /\ UNCHANGED <<script, written, ledger, local, up, gen, open, hand, crashes, closes, typed, told, asked, alone>>
           /\ UNCHANGED <<named, asks, fails, askedN, finished, wrong, means, went>>

IsPicked(c) == ledger.pick[1] = "chat" /\ ledger.pick[2] = c

(* The agent of a chat asks the user something, in the remote chat. *)
AskUser(w, c) ==
    /\ up[w] /\ c \in open[w] /\ asks = {} /\ askedN < MaxAsks
    /\ asks' = {[c |-> c, plain |-> ~SaysHow \/ IsPicked(c)]}
    /\ askedN' = askedN + 1
    /\ UNCHANGED <<script, written, ledger, local, up, gen, open, hand, crashes, closes, typed, told, asked, alone>>
    /\ UNCHANGED <<named, shown, fails, finished, wrong, means, went>>

(* A chat is closed in VS Code. What the window had in hand for it is told, see desk.ts. *)
CloseChat(w, c) ==
    /\ up[w] /\ c \in open[w] /\ closes < MaxCloses
    /\ open' = [open EXCEPT ![w] = @ \ {c}]
    /\ closes' = closes + 1
    /\ asks' = {q \in asks : q.c # c}
    /\ UNCHANGED <<script, written, ledger, local, up, gen, hand, crashes, typed, told, asked, alone>>
    /\ UNCHANGED <<named, shown, fails, askedN, finished, wrong, means, went>>

-----------------------------------------------------------------------------
(* The router: read the ledger and see which windows are there, then commit one step. Both may be old by then. *)

Read(w) == /\ up[w] /\ local[w] = <<>>
           /\ local' = [local EXCEPT ![w] = <<[s |-> ledger, gen |-> gen, open |-> open, named |-> named, really |-> up,
                                                    up |-> [x \in Windows |-> up[x] /\ (x \in shown \/ x = w)]]>>]
           /\ UNCHANGED <<script, written, ledger, up, gen, open, hand, crashes, closes, typed, told, asked, alone, more>>

Mine(w) == Cas => ledger.n = local[w][1].s.n

(* What the other windows read is old once the ledger changes, and then they can only look again. With Cas that is *)
(* done here at once, which saves TLC most of its work. Without it they go on with what they read.                 *)
Changed(w) == local' = [x \in Windows |-> IF Cas \/ x = w THEN <<>> ELSE local[x]]
Same == local' = [x \in Windows |-> IF Cas THEN <<>> ELSE local[x]]

(* It writes what it made of the version that it read. *)
Commit(w, s) == /\ ledger' = [s EXCEPT !.n = ledger.n + 1]
                /\ Changed(w)
                /\ UNCHANGED <<script, written, up, gen, open, hand, crashes, closes, typed, told>>
                \* When something else is picked, the user is told that a question that waits now needs a reply to it.
                /\ asks' = IF SaysHow /\ s.pick # ledger.pick
                           THEN {[q EXCEPT !.plain = @ /\ s.pick[1] = "chat" /\ s.pick[2] = q.c] : q \in asks} ELSE asks
                /\ UNCHANGED <<named, shown, fails, askedN, finished, means>>

(* Another window was faster: look again. *)
Stale(w) == /\ up[w] /\ local[w] # <<>> /\ ~Mine(w)
            /\ local' = [local EXCEPT ![w] = <<>>]
            /\ UNCHANGED <<script, written, ledger, up, gen, open, hand, crashes, closes, typed, told, asked, alone, more>>

IsOpen(v, c) == c \in Chats /\ v.up[Where(c)] /\ c \in v.open[Where(c)]
(* The pick is found: in the same opening of its window, or later by its lasting id. *)
Found(v, p) == p[1] = "chat" /\ IsOpen(v, p[2]) /\ (p[3] = v.gen[Where(p[2])] \/ p[4])
As(v, c) == Pick(c, v.gen[Where(c)], c \in v.named)
Letter(v, m, c) == [m |-> m, win |-> Where(c), gen |-> v.gen[Where(c)], chat |-> c, state |-> "sent", make |-> FALSE]
(* /newcode: any window makes the project, and that one opens the window of it. *)
Make(v, m, c, x) == [Letter(v, m, c) EXCEPT !.win = x, !.gen = v.gen[x], !.make = TRUE]
Shown(v) == UNION {v.open[x] : x \in {y \in Windows : v.up[y]}}
Seen(v) == {x \in Windows : v.up[x]}

(* What waits for a pick goes to the chat that is opened now. *)
Tied(q, m) == [i \in 1..Len(q) |-> IF Ties /\ q[i].to = 0 THEN [q[i] EXCEPT !.to = m] ELSE q[i]]
(* It is told where it goes, if it waited for a pick. What waits for a chat that is being opened is not asked about. *)
AskedNow(s) == IF s.pick[1] = "opening" THEN asked ELSE asked \cup Ms(Loose(s))

(* The only chat there is, once it is sure that no other window is still opening. *)
Only(v) == Cardinality(Seen(v)) = 1 /\ Cardinality(Shown(v)) = 1 /\ (Waits => {x \in Windows : v.really[x]} = Seen(v))

(* The next message of the user, in the order they were written. *)
Handle(w) ==
    /\ up[w] /\ local[w] # <<>> /\ Mine(w)
    /\ LET v == local[w][1]
           s == [v.s EXCEPT !.next = @ + 1]
           m == v.s.next
           what == script[m]
       IN /\ m <= written
          /\ CASE what = <<"text">> ->
                    /\ IF Found(v, s.pick) /\ Loose(s) = <<>>
                       THEN Commit(w, [s EXCEPT !.pick = As(v, @[2]), !.letters = @ \cup {Letter(v, m, s.pick[2])}]) /\ UNCHANGED <<asked, alone>>
                       ELSE /\ Commit(w, [s EXCEPT !.kept = Append(@, [m |-> m, to |-> IF Ties /\ s.pick[1] = "opening" THEN s.pick[2] ELSE 0])])
                            /\ asked' = IF s.pick = Ask THEN asked \cup {m} ELSE asked
                            /\ UNCHANGED alone
                    /\ UNCHANGED went
               [] what = <<"off">> -> Commit(w, [s EXCEPT !.pick = Ask]) /\ asked' = AskedNow(s) /\ UNCHANGED <<alone, went>>
               [] what[1] = "use" ->
                    \* A chat that is gone: not back to the one before, which the user just left.
                    /\ Commit(w, [s EXCEPT !.pick = IF IsOpen(v, what[2]) THEN As(v, what[2]) ELSE Ask])
                    /\ asked' = AskedNow(s) /\ UNCHANGED <<alone, went>>
               [] what = <<"new">> ->
                    \* In the project of the picked chat, or of the only one. Otherwise the user is told to pick one, and nothing changes.
                    LET from == IF Found(v, s.pick) THEN {s.pick[2]} ELSE IF s.pick \in {None, Ask} /\ Only(v) THEN Shown(v) ELSE {}
                    IN IF from = {} THEN Commit(w, s) /\ UNCHANGED <<asked, alone, went>>
                       ELSE LET c == New(Where(CHOOSE x \in from : TRUE), m)
                            IN /\ Commit(w, [s EXCEPT !.pick = IF HoldForNew THEN Opening(m) ELSE @, !.kept = Tied(@, m), !.letters = @ \cup {Letter(v, m, c)}])
                               /\ asked' = AskedNow(s) /\ went' = [went EXCEPT ![m] = c] /\ UNCHANGED alone
               [] what[1] = "code" ->
                    \* The same project again while it is still being opened: that one goes on.
                    LET same == {l \in s.letters : l.make /\ Where(l.chat) = what[2]}
                    IN /\ asked' = AskedNow(s) /\ UNCHANGED alone
                       /\ IF same # {}
                          THEN LET l == CHOOSE x \in same : TRUE
                               IN Commit(w, [s EXCEPT !.pick = Opening(l.m), !.kept = Tied(@, l.m)]) /\ went' = [went EXCEPT ![m] = l.chat]
                          ELSE \E x \in Seen(v) :
                               /\ Commit(w, [s EXCEPT !.pick = IF HoldForNew THEN Opening(m) ELSE @, !.kept = Tied(@, m), !.letters = @ \cup {Make(v, m, New(what[2], m), x)}])
                               /\ went' = [went EXCEPT ![m] = New(what[2], m)]
    /\ UNCHANGED wrong

(* Nothing was ever picked. With several windows the user is asked. A single one must have been the only one for 15    *)
(* seconds in the code. That this is long enough for each window to show up is assumed here.                          *)
Decide(w) ==
    /\ up[w] /\ local[w] # <<>> /\ Mine(w)
    /\ LET v == local[w][1]
           s == v.s
           there == {x \in Windows : v.really[x]}
                  wait == Loose(s)
       IN /\ wait # <<>> /\ s.pick = None
          /\ (Waits /\ Cardinality(Seen(v)) = 1) => there = Seen(v)
          /\ IF Cardinality(Seen(v)) = 1 /\ Cardinality(Shown(v)) = 1
             THEN LET c == CHOOSE x \in Shown(v) : TRUE
                  IN /\ Commit(w, [s EXCEPT !.pick = As(v, c), !.kept = SelectSeq(@, LAMBDA k : k.to # 0), !.letters = @ \cup {Letter(v, n, c) : n \in Ms(wait)}])
                     /\ alone' = IF there = Seen(v) THEN alone \cup {c} ELSE alone
                     /\ UNCHANGED asked
             ELSE /\ Commit(w, [s EXCEPT !.pick = Ask])
                  /\ asked' = asked \cup Ms(wait)
                  /\ UNCHANGED alone
    /\ UNCHANGED <<wrong, went>>

(* What was kept goes to the chat that is picked now, all at once and in order. *)
SendKept(w) ==
    /\ up[w] /\ local[w] # <<>> /\ Mine(w)
    /\ LET v == local[w][1]
           s == v.s
       IN /\ Loose(s) # <<>> /\ Found(v, s.pick)
          /\ Commit(w, [s EXCEPT !.kept = SelectSeq(@, LAMBDA k : k.to # 0), !.pick = As(v, @[2]), !.letters = @ \cup {Letter(v, n, s.pick[2]) : n \in Ms(Loose(s))}])
    /\ UNCHANGED <<asked, alone, wrong, went>>

(* The picked chat stays away for longer than a reload takes. The user is told, and asked to pick. *)
PickGone(w) ==
    /\ up[w] /\ local[w] # <<>> /\ Mine(w)
    /\ LET v == local[w][1]
           s == v.s
       IN /\ s.pick[1] = "chat" /\ ~Found(v, s.pick) /\ Loose(s) # <<>>
          /\ Commit(w, [s EXCEPT !.pick = Ask])
          /\ asked' = asked \cup Ms(Loose(s))
          /\ wrong' = IF IsOpen(v, s.pick[2]) /\ s.pick[2] \in finished THEN wrong \cup {s.pick[2]} ELSE wrong
    /\ UNCHANGED <<alone, went>>

(* An hour without a pick. *)
Expire(w) ==
    /\ up[w] /\ local[w] # <<>> /\ Mine(w)
    /\ LET s == local[w][1].s
       IN /\ Loose(s) # <<>> /\ s.pick = Ask
          /\ LET k == Head(Loose(s)) IN Commit(w, [s EXCEPT !.kept = SelectSeq(@, LAMBDA x : x # k), !.tells = @ \cup {k.m}])
    /\ UNCHANGED <<asked, alone, wrong, went>>

(* A letter whose window is gone. If that window opened a chat, nothing is picked now. What was written *)
(* for that chat is asked about, or told, in the next step.                                                    *)
Lost(w) ==
    /\ up[w] /\ local[w] # <<>> /\ Mine(w)
    /\ LET v == local[w][1]
           s == v.s
       IN \E l \in s.letters :
            /\ ~v.up[l.win] \/ v.gen[l.win] # l.gen
            /\ Commit(w, [s EXCEPT !.letters = @ \ {l}, !.tells = @ \cup {l.m},
                                   !.pick = IF @ = Opening(l.m) THEN Ask ELSE @])
    /\ UNCHANGED <<asked, alone, wrong, went>>

(* The chat that messages were written for could not be opened. With nothing picked, the user is asked about them. If   *)
(* the user went on to something else, they are told: what is for one project must not go to another.                   *)
Unopened(w) ==
    /\ up[w] /\ local[w] # <<>> /\ Mine(w)
    /\ LET s == local[w][1].s
           lost == {i \in 1..Len(s.kept) : s.kept[i].to # 0 /\ \A l \in s.letters : l.m # s.kept[i].to}
           ms == {s.kept[i].m : i \in lost}
       IN /\ lost # {}
          /\ IF s.pick \in {None, Ask}
             THEN /\ Commit(w, [s EXCEPT !.kept = [i \in 1..Len(@) |-> IF i \in lost THEN [@[i] EXCEPT !.to = 0] ELSE @[i]]])
                  /\ asked' = asked \cup ms
             ELSE /\ Commit(w, [s EXCEPT !.kept = SelectSeq(@, LAMBDA k : k.m \notin ms), !.tells = @ \cup ms])
                  /\ UNCHANGED asked
    /\ UNCHANGED <<alone, wrong, went>>

-----------------------------------------------------------------------------
(* Notices are posted first and ticked off then, so a crash between the two can only say one twice. *)

TickOff(m) == ledger' = [ledger EXCEPT !.n = @ + 1, !.tells = @ \ {m}] /\ Same

Post(w, m) == /\ TellFirst /\ up[w] /\ m \in ledger.tells /\ m \notin told
              /\ told' = told \cup {m}
              /\ UNCHANGED <<script, written, ledger, local, up, gen, open, hand, crashes, closes, typed, asked, alone, more>>
PostDone(w, m) == /\ TellFirst /\ up[w] /\ m \in ledger.tells /\ m \in told
                  /\ TickOff(m)
                  /\ UNCHANGED <<script, written, up, gen, open, hand, crashes, closes, typed, told, asked, alone, more>>
(* The other way round, a window that crashes after ticking it off never posts it. *)
OffFirst(w, m) == /\ ~TellFirst /\ up[w] /\ m \in ledger.tells
                  /\ TickOff(m)
                  /\ \/ told' = told \cup {m} /\ UNCHANGED <<up, hand, crashes>>
                     \/ /\ crashes < MaxCrashes /\ crashes' = crashes + 1 /\ UNCHANGED told
                        /\ up' = [up EXCEPT ![w] = FALSE] /\ hand' = [hand EXCEPT ![w] = <<>>]
                  /\ UNCHANGED <<script, written, gen, open, closes, typed, asked, alone, more>>

-----------------------------------------------------------------------------
(* The window that has the chat. It marks a message as taken before it types it in, never after. *)

ForMe(w) == {l \in ledger.letters : l.win = w /\ l.gen = gen[w] /\ l.state = "sent"}

Take(w) == /\ up[w] /\ ForMe(w) # {}
           /\ LET l == CHOOSE x \in ForMe(w) : \A y \in ForMe(w) : x.m <= y.m
              IN /\ ledger' = [ledger EXCEPT !.n = @ + 1, !.letters = (@ \ {l}) \cup {[l EXCEPT !.state = "taken"]}]
                 /\ hand' = [hand EXCEPT ![w] = Append(@, [l EXCEPT !.state = "taken"])]
           /\ Same
           /\ UNCHANGED <<script, written, up, gen, open, crashes, closes, typed, told, asked, alone, more>>

Type(w) == /\ up[w] /\ hand[w] # <<>>
           /\ LET l == Head(hand[w])
              IN /\ IsText(l.m) /\ l.chat \in open[w] /\ l.state = "taken"
                 /\ typed' = [typed EXCEPT ![l.chat] = Append(@, l.m)]
                 /\ hand' = [hand EXCEPT ![w] = <<[l EXCEPT !.state = "typed"]>> \o Tail(@)]
                 /\ named' = named \cup {l.chat}
                 /\ asks' = {q \in asks : q.c # l.chat}  \* it is the answer
           /\ UNCHANGED <<script, written, ledger, local, up, gen, open, crashes, closes, told, asked, alone>>
           /\ UNCHANGED <<shown, fails, askedN, finished, wrong, means, went>>

(* The answer is posted, or that the chat was closed, and only then the letter is ended. *)
Answer(w) == /\ up[w] /\ hand[w] # <<>>
             /\ LET l == Head(hand[w])
                IN /\ IsText(l.m) /\ (l.state = "typed" \/ (l.state = "taken" /\ l.chat \notin open[w]))
                   /\ told' = told \cup {l.m}
                   /\ hand' = [hand EXCEPT ![w] = <<[l EXCEPT !.state = "answered"]>> \o Tail(@)]
             /\ UNCHANGED <<script, written, ledger, local, up, gen, open, crashes, closes, typed, asked, alone, more>>

(* With the answer, the pick learns the lasting id, in one step with ending the letter. *)
Finish(w) == /\ up[w] /\ hand[w] # <<>>
             /\ LET l == Head(hand[w])
                IN /\ l.state = "answered"
                   /\ ledger' = [ledger EXCEPT !.n = @ + 1, !.letters = {k \in @ : k.m # l.m},
                                    !.pick = IF Learns /\ @[1] = "chat" /\ @[2] = l.chat /\ @[3] = gen[w] THEN Pick(l.chat, gen[w], l.chat \in named) ELSE @]
                   /\ hand' = [hand EXCEPT ![w] = Tail(@)]
                   /\ finished' = IF l.m \in {typed[l.chat][i] : i \in 1..Len(typed[l.chat])} THEN finished \cup {l.chat} ELSE finished
             /\ Same
             /\ UNCHANGED <<script, written, up, gen, open, crashes, closes, typed, told, asked, alone>>
             /\ UNCHANGED <<named, shown, asks, fails, askedN, wrong, means, went>>

InLedger(l) == \E k \in ledger.letters : k.m = l.m

(* For /newcode: the window that opened the project sees the new one, and gives it the letter. In one step, so one of   *)
(* them always has it.                                                                                                  *)
PassOn(w) == /\ up[w] /\ hand[w] # <<>>
             /\ LET l == Head(hand[w])
                    t == Where(l.chat)
                IN /\ l.make /\ up[t] /\ (t \in shown \/ t = w)
                   /\ ledger' = [ledger EXCEPT !.n = @ + 1, !.letters = {IF k.m = l.m THEN [k EXCEPT !.win = t, !.gen = gen[t], !.state = "sent", !.make = FALSE] ELSE k : k \in @}]
                   /\ hand' = [hand EXCEPT ![w] = Tail(@)]
             /\ Same
             /\ UNCHANGED <<script, written, up, gen, open, crashes, closes, typed, told, asked, alone, more>>

(* The chat is opened, and picked only if the user has not picked another one since. What was written for it goes there *)
(* in the same step.                                                                                                    *)
OpenNew(w) == /\ up[w] /\ hand[w] # <<>>
              /\ LET l == Head(hand[w])
                     mine == {k.m : k \in {ledger.kept[i] : i \in {j \in 1..Len(ledger.kept) : ledger.kept[j].to = l.m}}}
                     sent == {[l EXCEPT !.m = n, !.state = "sent"] : n \in mine}
                 IN /\ ~IsText(l.m) /\ l.state = "taken" /\ ~l.make
                    /\ open' = [open EXCEPT ![w] = @ \cup {l.chat}]
                    /\ ledger' = IF InLedger(l)
                                 THEN [ledger EXCEPT !.n = @ + 1, !.letters = {k \in @ : k.m # l.m} \cup sent,
                                                     !.kept = SelectSeq(@, LAMBDA k : k.to # l.m),
                                                     !.pick = IF ~HoldForNew \/ @ = Opening(l.m) THEN Pick(l.chat, gen[w], l.chat \in named) ELSE @]
                                 ELSE ledger
                    /\ hand' = [hand EXCEPT ![w] = Tail(@)]
                    /\ told' = told \cup {l.m}
              /\ Same
              /\ UNCHANGED <<script, written, up, gen, crashes, closes, typed, asked, alone, more>>

(* Or it can't be opened, or the window of the new project never says that it is there. The user is told. Unopened does *)
(* the rest.                                                                                                            *)
FailNew(w) == /\ up[w] /\ hand[w] # <<>> /\ fails < MaxFails
              /\ LET l == Head(hand[w])
                 IN /\ ~IsText(l.m) /\ l.state = "taken"
                    /\ ledger' = [ledger EXCEPT !.n = @ + 1, !.letters = {k \in @ : k.m # l.m}, !.pick = IF FreesFailed /\ @ = Opening(l.m) THEN Ask ELSE @]
                    /\ hand' = [hand EXCEPT ![w] = Tail(@)]
                    /\ told' = told \cup {l.m}
              /\ fails' = fails + 1
              /\ Same
              /\ UNCHANGED <<script, written, up, gen, open, crashes, closes, typed, asked, alone>>
              /\ UNCHANGED <<named, shown, asks, askedN, finished, wrong, means, went>>

-----------------------------------------------------------------------------
Router(w) == Handle(w) \/ Decide(w) \/ SendKept(w) \/ PickGone(w) \/ Lost(w) \/ Unopened(w) \/ Expire(w)
Notices(w) == \E m \in Msgs : Post(w, m) \/ PostDone(w, m) \/ OffFirst(w, m)
Desk(w) == Take(w) \/ Type(w) \/ Answer(w) \/ Finish(w) \/ PassOn(w) \/ OpenNew(w) \/ FailNew(w)
LetGo(w) == /\ up[w] /\ local[w] # <<>> /\ ~ENABLED Router(w)  \* nothing to do: look again later
            /\ local' = [local EXCEPT ![w] = <<>>]
            /\ UNCHANGED <<script, written, ledger, up, gen, open, hand, crashes, closes, typed, told, asked, alone, more>>

Next == \/ Write
        \/ \E w \in Windows : Crash(w) \/ Start(w) \/ Show(w) \/ Read(w) \/ Stale(w) \/ LetGo(w) \/ Router(w) \/ Notices(w) \/ Desk(w)
        \/ \E w \in Windows, c \in Chats : CloseChat(w, c) \/ AskUser(w, c)

(* What can happen does happen at some time. It is enough that one window goes on, whichever it is. *)
Fair == /\ WF_vars(Write)
        /\ WF_vars(\E w \in Windows : Start(w))
        /\ WF_vars(\E w \in Windows : Show(w))
        /\ WF_vars(\E w \in Windows : Read(w) \/ Stale(w) \/ LetGo(w))
        /\ WF_vars(\E w \in Windows : Notices(w))
        /\ WF_vars(\E w \in Windows : Desk(w))
        /\ SF_vars(\E w \in Windows : Router(w))

Spec == Init /\ [][Next]_vars /\ Fair

-----------------------------------------------------------------------------
(* What must hold. *)

Typings(m) == {<<c, i>> \in Chats \X (1..Len(script)) : i <= Len(typed[c]) /\ typed[c][i] = m}

(* No message is typed in twice, also not into two chats. *)
Once == \A m \in Msgs : Cardinality(Typings(m)) <= 1

(* A /newchat that only got an answer, as no chat was picked, changes nothing. *)
IsPick(j) == ~IsText(j) /\ (script[j] = <<"new">> => went[j] # None)
Target(j) == IF script[j] = <<"off">> THEN None ELSE IF script[j][1] = "use" THEN script[j][2] ELSE went[j]
Before(m) == {j \in 1..(m-1) : IsPick(j)}
Last(m) == CHOOSE j \in Before(m) : \A k \in Before(m) : k <= j

(* A message only gets into a chat that the user picked before it. Or, once the user was asked about it, into one    *)
(* picked after it. Or, if the user never picked any, into the only one there was.                                  *)
Picked == \A m \in Msgs : \A p \in Typings(m) :
            \/ Before(m) # {} /\ p[1] = Target(Last(m))
            \/ m \in asked /\ \E j \in Msgs : j > m /\ IsPick(j) /\ p[1] = Target(j)
            \/ Before(m) = {} /\ p[1] \in alone

(* Within a chat they are typed in the order they were written. *)
Order == \A c \in Chats : \A i, j \in 1..Len(typed[c]) : i < j => typed[c][i] < typed[c][j]

(* At any moment, each message that was read is somewhere: kept, on its way, about to be told, or told. *)
Somewhere == \A m \in Msgs : IsText(m) /\ m < ledger.next =>
               \/ m \in told \/ m \in ledger.tells
               \/ \E i \in 1..Len(ledger.kept) : ledger.kept[i].m = m
               \/ \E l \in ledger.letters : l.m = m

(* Messages wait for a new chat only as long as one is being opened. *)
Opens == ledger.pick[1] = "opening" => \E l \in ledger.letters : l.m = ledger.pick[2]

(* A chat that answered and is open is never called closed, also after a reload. *)
Known == wrong = {}

(* When the user answers a question the way it said, the answer gets to the chat that asked, or the user is asked. *)
Answers == \A m \in Msgs : means[m] # None => \A p \in Typings(m) : p[1] = means[m] \/ m \in asked

(* In the end the user hears about every message: an answer, or that it did not get through. *)
Told == \A m \in 1..3 : (m \in Msgs /\ IsText(m)) ~> (m \in told)
(* And nothing stays behind. *)
Clean == <>[](ledger.kept = <<>> /\ ledger.letters = {} /\ ledger.tells = {})
=============================================================================
