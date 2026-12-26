----------------------------- MODULE RemoteChat -----------------------------
(***************************************************************************)
(* How a message from a chat app reaches a chat in VS Code, when several   *)
(* windows share one remote chat and each of them can close at any moment. *)
(* The code is in src/remote/ledger.ts, router.ts and desk.ts.             *)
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
          HoldForNew,  \* FALSE: after /new, messages still go to the old chat until the new one is there
          TellFirst    \* FALSE: a notice is ticked off before it is posted

None == <<"none">>
Ask == <<"ask">>              \* nothing is picked, and only the user can change that
Opening(m) == <<"opening", m>>  \* message m was /new, and its window has not opened the chat yet
New(w) == <<"new", w>>
Chats == Windows \cup {New(w) : w \in Windows}

VARIABLES script,      \* what the user writes, chosen at the start
          written,     \* how much of it was written
          ledger,      \* the shared record
          local,       \* per window: what it read as the router, or nothing
          up, gen,     \* per window: whether it is open, and which opening of it this is
          open,        \* per window: the chats open in it. A reload brings back the ones from before
          hand,        \* per window: the messages that it took, in memory only
          crashes, closes,
          \* What happened, only to check it:
          typed,       \* the messages typed into each chat, in order
          told,        \* the messages the user got an answer or a notice about
          asked,       \* the messages the user was asked to pick a chat for
          alone        \* the chats that were the only one, when a message came and nothing was picked

vars == <<script, written, ledger, local, up, gen, open, hand, crashes, closes, typed, told, asked, alone>>

Msgs == 1..Len(script)
IsText(m) == script[m] = <<"text">>
Where(c) == IF c \in Windows THEN c ELSE c[2]

(* letters: [m, win, gen, chat, state], state is sent or taken.  tells: what still has to be posted. *)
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

-----------------------------------------------------------------------------
(* The user, and what goes wrong. *)

Write == /\ written < Len(script)
         /\ written' = written + 1
         /\ UNCHANGED <<script, ledger, local, up, gen, open, hand, crashes, closes, typed, told, asked, alone>>

Crash(w) == /\ up[w] /\ crashes < MaxCrashes
            /\ up' = [up EXCEPT ![w] = FALSE]
            /\ local' = [local EXCEPT ![w] = <<>>]
            /\ hand' = [hand EXCEPT ![w] = <<>>]
            /\ crashes' = crashes + 1
            /\ UNCHANGED <<script, written, ledger, gen, open, closes, typed, told, asked, alone>>

Start(w) == /\ ~up[w]
            /\ up' = [up EXCEPT ![w] = TRUE]
            /\ gen' = [gen EXCEPT ![w] = @ + 1]
            /\ UNCHANGED <<script, written, ledger, local, open, hand, crashes, closes, typed, told, asked, alone>>

(* A chat is closed in VS Code. What the window had in hand for it is told, see desk.ts. *)
CloseChat(w, c) ==
    /\ up[w] /\ c \in open[w] /\ closes < MaxCloses
    /\ open' = [open EXCEPT ![w] = @ \ {c}]
    /\ closes' = closes + 1
    /\ UNCHANGED <<script, written, ledger, local, up, gen, hand, crashes, typed, told, asked, alone>>

-----------------------------------------------------------------------------
(* The router: read the ledger and see which windows are there, then commit one step. Both may be old by then. *)

Read(w) == /\ up[w] /\ local[w] = <<>>
           /\ local' = [local EXCEPT ![w] = <<[s |-> ledger, up |-> up, gen |-> gen, open |-> open]>>]
           /\ UNCHANGED <<script, written, ledger, up, gen, open, hand, crashes, closes, typed, told, asked, alone>>

Mine(w) == Cas => ledger.n = local[w][1].s.n

(* What the other windows read is old once the ledger changes, and then they can only look again. With Cas that is *)
(* done here at once, which saves TLC most of its work. Without it they go on with what they read.                 *)
Changed(w) == local' = [x \in Windows |-> IF Cas \/ x = w THEN <<>> ELSE local[x]]
Same == local' = [x \in Windows |-> IF Cas THEN <<>> ELSE local[x]]

(* It writes what it made of the version that it read. *)
Commit(w, s) == /\ ledger' = [s EXCEPT !.n = ledger.n + 1]
                /\ Changed(w)
                /\ UNCHANGED <<script, written, up, gen, open, hand, crashes, closes, typed, told>>

(* Another window was faster: look again. *)
Stale(w) == /\ up[w] /\ local[w] # <<>> /\ ~Mine(w)
            /\ local' = [local EXCEPT ![w] = <<>>]
            /\ UNCHANGED <<script, written, ledger, up, gen, open, hand, crashes, closes, typed, told, asked, alone>>

IsOpen(v, c) == c \in Chats /\ v.up[Where(c)] /\ c \in v.open[Where(c)]
Letter(v, m, c) == [m |-> m, win |-> Where(c), gen |-> v.gen[Where(c)], chat |-> c, state |-> "sent"]
Shown(v) == UNION {v.open[x] : x \in {y \in Windows : v.up[y]}}
Seen(v) == {x \in Windows : v.up[x]}

(* The next message of the user, in the order they were written. *)
Handle(w) ==
    /\ up[w] /\ local[w] # <<>> /\ Mine(w)
    /\ LET v == local[w][1]
           s == [v.s EXCEPT !.next = @ + 1]
           m == v.s.next
           what == script[m]
       IN /\ m <= written
          /\ CASE what = <<"text">> ->
                    \* The only chat there is, and nothing was picked: it goes there.
                    IF s.pick = None /\ Cardinality(Seen(v)) = 1 /\ Cardinality(Shown(v)) = 1
                    THEN LET c == CHOOSE x \in Shown(v) : TRUE
                         IN /\ Commit(w, [s EXCEPT !.pick = c, !.letters = @ \cup {Letter(v, m, c)}])
                            /\ alone' = alone \cup {c} /\ UNCHANGED asked
                    ELSE IF IsOpen(v, s.pick) /\ s.kept = <<>>
                    THEN Commit(w, [s EXCEPT !.letters = @ \cup {Letter(v, m, s.pick)}]) /\ UNCHANGED <<asked, alone>>
                    ELSE /\ Commit(w, [s EXCEPT !.kept = Append(@, m), !.pick = IF @ = None THEN Ask ELSE @])
                         /\ asked' = IF s.pick \in {None, Ask} THEN asked \cup {m} ELSE asked
                         /\ UNCHANGED alone
               [] what = <<"off">> -> Commit(w, [s EXCEPT !.pick = Ask]) /\ asked' = asked \cup {s.kept[i] : i \in 1..Len(s.kept)} /\ UNCHANGED alone
               [] what[1] = "use" ->
                    \* A chat that is gone: not back to the one before, which the user just left.
                    /\ Commit(w, [s EXCEPT !.pick = IF IsOpen(v, what[2]) THEN what[2] ELSE Ask])
                    /\ asked' = asked \cup {s.kept[i] : i \in 1..Len(s.kept)} /\ UNCHANGED alone
               [] what[1] = "new" ->
                    /\ Commit(w, IF v.up[what[2]] THEN [s EXCEPT !.pick = IF HoldForNew THEN Opening(m) ELSE @, !.letters = @ \cup {Letter(v, m, New(what[2]))}]
                                                  ELSE [s EXCEPT !.pick = Ask])
                    /\ asked' = asked \cup {s.kept[i] : i \in 1..Len(s.kept)} /\ UNCHANGED alone

(* What was kept goes to the chat that is picked now, all at once and in order. *)
SendKept(w) ==
    /\ up[w] /\ local[w] # <<>> /\ Mine(w)
    /\ LET v == local[w][1]
           s == v.s
       IN /\ s.kept # <<>> /\ IsOpen(v, s.pick)
          /\ Commit(w, [s EXCEPT !.kept = <<>>, !.letters = @ \cup {Letter(v, s.kept[i], s.pick) : i \in 1..Len(s.kept)}])
    /\ UNCHANGED <<asked, alone>>

(* The picked chat stays away for longer than a reload takes. The user is told, and asked to pick. *)
PickGone(w) ==
    /\ up[w] /\ local[w] # <<>> /\ Mine(w)
    /\ LET v == local[w][1]
           s == v.s
       IN /\ s.pick \in Chats /\ ~IsOpen(v, s.pick) /\ s.kept # <<>>
          /\ Commit(w, [s EXCEPT !.pick = Ask])
          /\ asked' = asked \cup {s.kept[i] : i \in 1..Len(s.kept)}
    /\ UNCHANGED alone

(* An hour without a pick. *)
Expire(w) ==
    /\ up[w] /\ local[w] # <<>> /\ Mine(w)
    /\ LET s == local[w][1].s
       IN /\ s.kept # <<>> /\ s.pick = Ask
          /\ Commit(w, [s EXCEPT !.kept = Tail(@), !.tells = @ \cup {Head(s.kept)}])
    /\ UNCHANGED <<asked, alone>>

(* A letter whose window is gone. If that window opened a chat for /new, nothing is picked now. *)
Lost(w) ==
    /\ up[w] /\ local[w] # <<>> /\ Mine(w)
    /\ LET v == local[w][1]
           s == v.s
       IN \E l \in s.letters :
            /\ ~v.up[l.win] \/ v.gen[l.win] # l.gen
            /\ Commit(w, [s EXCEPT !.letters = @ \ {l}, !.tells = @ \cup {l.m},
                                   !.pick = IF @ = Opening(l.m) THEN Ask ELSE @])
            /\ asked' = IF IsText(l.m) THEN asked ELSE asked \cup {s.kept[i] : i \in 1..Len(s.kept)}
    /\ UNCHANGED alone

-----------------------------------------------------------------------------
(* Notices are posted first and ticked off then, so a crash between the two can only say one twice. *)

TickOff(m) == ledger' = [ledger EXCEPT !.n = @ + 1, !.tells = @ \ {m}] /\ Same

Post(w, m) == /\ TellFirst /\ up[w] /\ m \in ledger.tells /\ m \notin told
              /\ told' = told \cup {m}
              /\ UNCHANGED <<script, written, ledger, local, up, gen, open, hand, crashes, closes, typed, asked, alone>>
PostDone(w, m) == /\ TellFirst /\ up[w] /\ m \in ledger.tells /\ m \in told
                  /\ TickOff(m)
                  /\ UNCHANGED <<script, written, up, gen, open, hand, crashes, closes, typed, told, asked, alone>>
(* The other way round, a window that crashes after ticking it off never posts it. *)
OffFirst(w, m) == /\ ~TellFirst /\ up[w] /\ m \in ledger.tells
                  /\ TickOff(m)
                  /\ \/ told' = told \cup {m} /\ UNCHANGED <<up, hand, crashes>>
                     \/ /\ crashes < MaxCrashes /\ crashes' = crashes + 1 /\ UNCHANGED told
                        /\ up' = [up EXCEPT ![w] = FALSE] /\ hand' = [hand EXCEPT ![w] = <<>>]
                  /\ UNCHANGED <<script, written, gen, open, closes, typed, asked, alone>>

-----------------------------------------------------------------------------
(* The window that has the chat. It marks a message as taken before it types it in, never after. *)

ForMe(w) == {l \in ledger.letters : l.win = w /\ l.gen = gen[w] /\ l.state = "sent"}

Take(w) == /\ up[w] /\ ForMe(w) # {}
           /\ LET l == CHOOSE x \in ForMe(w) : \A y \in ForMe(w) : x.m <= y.m
              IN /\ ledger' = [ledger EXCEPT !.n = @ + 1, !.letters = (@ \ {l}) \cup {[l EXCEPT !.state = "taken"]}]
                 /\ hand' = [hand EXCEPT ![w] = Append(@, [l EXCEPT !.state = "taken"])]
           /\ Same
           /\ UNCHANGED <<script, written, up, gen, open, crashes, closes, typed, told, asked, alone>>

Did(w, l) == \E i \in 1..Len(typed[l.chat]) : typed[l.chat][i] = l.m

Type(w) == /\ up[w] /\ hand[w] # <<>>
           /\ LET l == Head(hand[w])
              IN /\ IsText(l.m) /\ l.chat \in open[w] /\ l.state = "taken"
                 /\ typed' = [typed EXCEPT ![l.chat] = Append(@, l.m)]
                 /\ hand' = [hand EXCEPT ![w] = <<[l EXCEPT !.state = "typed"]>> \o Tail(@)]
           /\ UNCHANGED <<script, written, ledger, local, up, gen, open, crashes, closes, told, asked, alone>>

(* The answer is posted, or that the chat was closed, and only then the letter is ended. *)
Answer(w) == /\ up[w] /\ hand[w] # <<>>
             /\ LET l == Head(hand[w])
                IN /\ IsText(l.m) /\ (l.state = "typed" \/ (l.state = "taken" /\ l.chat \notin open[w]))
                   /\ told' = told \cup {l.m}
                   /\ hand' = [hand EXCEPT ![w] = <<[l EXCEPT !.state = "answered"]>> \o Tail(@)]
             /\ UNCHANGED <<script, written, ledger, local, up, gen, open, crashes, closes, typed, asked, alone>>

Finish(w) == /\ up[w] /\ hand[w] # <<>>
             /\ LET l == Head(hand[w])
                IN /\ l.state = "answered"
                   /\ ledger' = [ledger EXCEPT !.n = @ + 1, !.letters = {k \in @ : k.m # l.m}]
                   /\ hand' = [hand EXCEPT ![w] = Tail(@)]
             /\ Same
             /\ UNCHANGED <<script, written, up, gen, open, crashes, closes, typed, told, asked, alone>>

(* For /new: the chat is opened, and picked only if the user has not picked another one since. *)
OpenNew(w) == /\ up[w] /\ hand[w] # <<>>
              /\ LET l == Head(hand[w])
                 IN /\ ~IsText(l.m) /\ l.state = "taken"
                    /\ open' = [open EXCEPT ![w] = @ \cup {l.chat}]
                    /\ ledger' = [ledger EXCEPT !.n = @ + 1, !.letters = {k \in @ : k.m # l.m},
                            !.pick = IF \E k \in ledger.letters : k.m = l.m /\ (~HoldForNew \/ @ = Opening(l.m)) THEN l.chat ELSE @]
                    /\ hand' = [hand EXCEPT ![w] = Tail(@)]
                    /\ told' = told \cup {l.m}
              /\ Same
              /\ UNCHANGED <<script, written, up, gen, crashes, closes, typed, asked, alone>>

-----------------------------------------------------------------------------
Router(w) == Handle(w) \/ SendKept(w) \/ PickGone(w) \/ Lost(w) \/ Expire(w)
Notices(w) == \E m \in Msgs : Post(w, m) \/ PostDone(w, m) \/ OffFirst(w, m)
Desk(w) == Take(w) \/ Type(w) \/ Answer(w) \/ Finish(w) \/ OpenNew(w)
LetGo(w) == /\ up[w] /\ local[w] # <<>> /\ ~ENABLED Router(w)  \* nothing to do: look again later
            /\ local' = [local EXCEPT ![w] = <<>>]
            /\ UNCHANGED <<script, written, ledger, up, gen, open, hand, crashes, closes, typed, told, asked, alone>>

Next == \/ Write
        \/ \E w \in Windows : Crash(w) \/ Start(w) \/ Read(w) \/ Stale(w) \/ LetGo(w) \/ Router(w) \/ Notices(w) \/ Desk(w)
        \/ \E w \in Windows, c \in Chats : CloseChat(w, c)

(* What can happen does happen at some time. It is enough that one window goes on, whichever it is. *)
Fair == /\ WF_vars(Write)
        /\ WF_vars(\E w \in Windows : Start(w))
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

IsPick(j) == ~IsText(j)
Target(j) == IF script[j] = <<"off">> THEN None ELSE IF script[j][1] = "use" THEN script[j][2] ELSE New(script[j][2])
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
               \/ \E i \in 1..Len(ledger.kept) : ledger.kept[i] = m
               \/ \E l \in ledger.letters : l.m = m

(* In the end the user hears about every message: an answer, or that it did not get through. *)
Told == \A m \in 1..3 : (m \in Msgs /\ IsText(m)) ~> (m \in told)
(* And nothing stays behind. *)
Clean == <>[](ledger.kept = <<>> /\ ledger.letters = {} /\ ledger.tells = {})
=============================================================================
