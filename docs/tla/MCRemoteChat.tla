---------------------------- MODULE MCRemoteChat ----------------------------
(* The sizes that TLC checks: two windows, and every way to write a few things. *)
EXTENDS RemoteChat
CONSTANTS a, b
Words == {<<"text">>, <<"off">>, <<"use", a>>, <<"use", b>>, <<"new">>, <<"code", a>>, <<"code", b>>}
(* The windows are alike, so the first one that is named can always be a. *)
AFirst(s) == \A i \in 1..Len(s) : (Len(s[i]) = 2 /\ s[i][2] = b) => \E j \in 1..(i-1) : Len(s[j]) = 2
Scripts(n) == {s \in [1..n -> Words] : (\E i \in 1..n : s[i] = <<"text">>) /\ AFirst(s)}
Two == Scripts(2)
Three == Scripts(3)
=============================================================================
