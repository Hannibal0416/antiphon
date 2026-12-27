----------------------------- MODULE SharedChat -----------------------------
(* One conversation in several windows of a Mac. One window runs its agent, and the others show it and pass on what the    *)
(* user writes. The code is in libs/core/src/together: holds.ts has the numbered files that say which window has it, and   *)
(* watcher.ts, following.ts and Chat.goOn what happens to a message when a window closes.                                 *)
(* test/unit/sharedModel.test.ts has the same steps under the same names, and tries every order of them.                   *)
EXTENDS Naturals, FiniteSets

CONSTANTS
  Windows,      \* Such as {a, b, c}
  MaxTakes,     \* How often the conversation gets a new window
  MaxCrashes,   \* How many windows can crash
  Checks,       \* A window looks again after it has made its number. Off, to see that this is needed
  StopsFirst    \* The conversation is free only once the agent has stopped. Off, to see that this is needed

VARIABLES
  owner,    \* Which window made each number: n.json
  freed,    \* The numbers that were let go: n.free
  pc,       \* What each window is doing
  n,        \* The number that it saw or made
  agent,    \* The windows whose agent runs
  at,       \* Which window a window watches, or itself
  msg,      \* The message that its user wrote there: "none", "way", "given", "took", "back"
  given,    \* How often the message of a window reached an agent
  crashes

vars == <<owner, freed, pc, n, agent, at, msg, given, crashes>>
files == <<owner, freed>>
line == <<at, msg, given>>

Numbers == DOMAIN owner
Top == IF Numbers = {} THEN 0 ELSE CHOOSE i \in Numbers : \A j \in Numbers : j <= i
IsThere(w) == pc[w] # "crashed"
Without(f, S) == [i \in DOMAIN f \ S |-> f[i]]
Goes(w, to) == pc' = [pc EXCEPT ![w] = to]

Init ==
  /\ owner = [i \in {} |-> 0] /\ freed = {}
  /\ pc = [w \in Windows |-> "wants"] /\ n = [w \in Windows |-> 0]
  /\ agent = {} /\ at = [w \in Windows |-> w]
  /\ msg = [w \in Windows |-> "none"] /\ given = [w \in Windows |-> 0]
  /\ crashes = 0

(* ------------------------------------------- Holds.take, one look at the disk at a time *)
Look(w) ==      \* The highest number
  /\ pc[w] = "wants" /\ at[w] = w
  /\ n' = [n EXCEPT ![w] = Top] /\ Goes(w, IF Top = 0 THEN "make" ELSE "read")
  /\ UNCHANGED <<files, agent, line, crashes>>
Read(w) ==      \* Whose it is. It can have been cleared away meanwhile
  /\ pc[w] = "read"
  /\ Goes(w, IF n[w] \in Numbers THEN "judge" ELSE "wants")
  /\ UNCHANGED <<files, n, agent, line, crashes>>
Judge(w) ==     \* Free, or left by a window that is gone. Else the user sees it from there
  /\ pc[w] = "judge"
  /\ LET free == n[w] \in freed
         gone == n[w] \in Numbers /\ ~IsThere(owner[n[w]])
     IN IF free \/ gone
        THEN Goes(w, "make") /\ UNCHANGED at
        ELSE /\ Goes(w, "wants")
             /\ IF n[w] \in Numbers /\ pc[owner[n[w]]] = "runs"
                THEN at' = [at EXCEPT ![w] = owner[n[w]]]
                ELSE UNCHANGED at
  /\ UNCHANGED <<files, n, agent, msg, given, crashes>>
Make(w) ==      \* Only one window can make a number
  /\ pc[w] = "make" /\ n[w] < MaxTakes
  /\ IF n[w] + 1 \in Numbers
     THEN Goes(w, "wants") /\ UNCHANGED <<files, n>>
     ELSE /\ owner' = [i \in Numbers \cup {n[w] + 1} |-> IF i = n[w] + 1 THEN w ELSE owner[i]]
          /\ n' = [n EXCEPT ![w] = @ + 1] /\ Goes(w, "check") /\ UNCHANGED freed
  /\ UNCHANGED <<agent, line, crashes>>
Check(w) ==     \* One that was slow can have made a number that was cleared away
  /\ pc[w] = "check"
  /\ IF Checks /\ Top # n[w]
     THEN Goes(w, "wants") /\ UNCHANGED agent
     ELSE Goes(w, "clear") /\ agent' = agent \cup {w}
  /\ UNCHANGED <<files, n, line, crashes>>
(* The files of lower numbers. The code keeps the last 20 of them: here a list of a folder is made in one moment, but on a   *)
(* disk it isn't, and could miss a file that is replaced meanwhile. test/unit/holds.test.ts tries that with real programs. *)
Clear(w) ==
  /\ pc[w] = "clear"
  /\ LET oldFree == {i \in freed : i < n[w]}
         old == {i \in Numbers : i < n[w]}
     IN IF oldFree # {} THEN freed' = freed \ oldFree /\ UNCHANGED <<owner, pc>>
        ELSE owner' = Without(owner, old) /\ Goes(w, "runs") /\ UNCHANGED freed
  /\ UNCHANGED <<n, agent, line, crashes>>

(* ----------------------------------------------- the window that runs it closes the chat *)
Close(w) ==     \* From here on it takes no message
  /\ pc[w] = "runs"
  /\ Goes(w, "closing")
  /\ IF StopsFirst THEN UNCHANGED freed ELSE freed' = freed \cup {n[w]}
  /\ UNCHANGED <<owner, n, agent, line, crashes>>
Stopped(w) ==   \* Its agent has stopped
  /\ pc[w] = "closing" /\ w \in agent
  /\ agent' = agent \ {w}
  /\ UNCHANGED <<files, pc, n, line, crashes>>
(* Whoever watched hears the end. What nobody took is back in the box, and it isn't sent again by itself. *)
HangUp(w) ==
  /\ at' = [x \in Windows |-> IF at[x] = w THEN x ELSE at[x]]
  /\ msg' = [x \in Windows |-> IF at[x] = w /\ x # w /\ msg[x] \in {"way", "given"} THEN "back" ELSE msg[x]]
Free(w) ==
  /\ pc[w] = "closing" /\ w \notin agent
  /\ freed' = freed \cup {n[w]} /\ Goes(w, "closed") /\ HangUp(w)
  /\ UNCHANGED <<owner, n, agent, given, crashes>>
(* Its agent ends with it, because nobody talks to that any more. *)
Crash(w) ==
  /\ pc[w] \notin {"crashed", "closed"} /\ crashes < MaxCrashes
  /\ Goes(w, "crashed") /\ agent' = agent \ {w} /\ crashes' = crashes + 1 /\ HangUp(w)
  /\ UNCHANGED <<files, n, given>>

Open(w) ==      \* The user opens the conversation there once more
  /\ pc[w] = "closed"
  /\ Goes(w, "wants")
  /\ UNCHANGED <<files, n, agent, line, crashes>>

(* ------------------------------------------------------ a message from a window that watches *)
Write(w) == /\ at[w] # w /\ msg[w] = "none" /\ IsThere(w)
            /\ msg' = [msg EXCEPT ![w] = "way"] /\ UNCHANGED <<files, pc, n, agent, at, given, crashes>>
Arrive(w) == /\ at[w] # w /\ msg[w] = "way" /\ pc[at[w]] = "runs"
             /\ msg' = [msg EXCEPT ![w] = "given"] /\ given' = [given EXCEPT ![w] = @ + 1]
             /\ UNCHANGED <<files, pc, n, agent, at, crashes>>
Took(w) == /\ at[w] # w /\ msg[w] = "given"
           /\ msg' = [msg EXCEPT ![w] = "took"] /\ UNCHANGED <<files, pc, n, agent, at, given, crashes>>

Takes(w) == Look(w) \/ Read(w) \/ Judge(w) \/ Make(w) \/ Check(w) \/ Clear(w)
Ends(w) == Stopped(w) \/ Free(w)
Next == \E w \in Windows : Takes(w) \/ Open(w) \/ Close(w) \/ Ends(w) \/ Crash(w) \/ Write(w) \/ Arrive(w) \/ Took(w)
Spec == Init /\ [][Next]_vars /\ \A w \in Windows : WF_vars(Takes(w)) /\ WF_vars(Ends(w))

(* ------------------------------------------------------------------------------- the rules *)
(* Two agents never write to the same conversation. *)
OneAgent == Cardinality(agent) <= 1
(* A message reaches an agent at most once. If it didn't, the user has it back or it is still on its way. *)
Once == \A w \in Windows : given[w] <= 1
NotLost == \A w \in Windows : (msg[w] = "took" => given[w] = 1) /\ (msg[w] = "way" => at[w] # w)
(* While a window that is open wants it, some window gets it in the end. *)
Someone == \A w \in Windows : (pc[w] = "wants" /\ at[w] = w /\ Top < MaxTakes) ~> (agent # {} \/ pc[w] = "crashed" \/ Top >= MaxTakes)
=============================================================================
