---- MODULE MCRemoteChat_TTrace_1798332699 ----
EXTENDS MCRemoteChat, Sequences, TLCExt, Toolbox, Naturals, TLC

_expression ==
    LET MCRemoteChat_TEExpression == INSTANCE MCRemoteChat_TEExpression
    IN MCRemoteChat_TEExpression!expression
----

_trace ==
    LET MCRemoteChat_TETrace == INSTANCE MCRemoteChat_TETrace
    IN MCRemoteChat_TETrace!trace
----

_inv ==
    ~(
        TLCGet("level") = Len(_TETrace)
        /\
        ledger = ([n |-> 5, next |-> 4, kept |-> <<>>, pick |-> <<"chat", a, 0, TRUE>>, letters |-> {[m |-> 1, gen |-> 0, win |-> b, chat |-> <<"new", a, 1>>, state |-> "sent", make |-> TRUE], [m |-> 2, gen |-> 0, win |-> a, chat |-> a, state |-> "taken", make |-> FALSE]}, tells |-> {}])
        /\
        means = (<<<<"none">>, <<"none">>, <<"none">>>>)
        /\
        named = ({a, b})
        /\
        went = (<<<<"new", a, 1>>, <<"none">>, <<"none">>>>)
        /\
        told = ({})
        /\
        finished = ({})
        /\
        crashes = (0)
        /\
        script = (<<<<"code", a>>, <<"text">>, <<"use", a>>>>)
        /\
        closes = (0)
        /\
        local = ((a :> <<>> @@ b :> <<>>))
        /\
        wrong = ({})
        /\
        gen = ((a :> 0 @@ b :> 0))
        /\
        typed = ((a :> <<2>> @@ b :> <<>> @@ <<"new", a, 1>> :> <<>> @@ <<"new", a, 2>> :> <<>> @@ <<"new", a, 3>> :> <<>> @@ <<"new", b, 1>> :> <<>> @@ <<"new", b, 2>> :> <<>> @@ <<"new", b, 3>> :> <<>>))
        /\
        alone = ({})
        /\
        shown = ({a, b})
        /\
        asked = ({})
        /\
        asks = ({})
        /\
        askedN = (0)
        /\
        written = (3)
        /\
        up = ((a :> TRUE @@ b :> TRUE))
        /\
        fails = (0)
        /\
        open = ((a :> {a} @@ b :> {b}))
        /\
        hand = ((a :> <<[m |-> 2, gen |-> 0, win |-> a, chat |-> a, state |-> "typed", make |-> FALSE]>> @@ b :> <<>>))
    )
----

_init ==
    /\ hand = _TETrace[1].hand
    /\ fails = _TETrace[1].fails
    /\ written = _TETrace[1].written
    /\ shown = _TETrace[1].shown
    /\ asked = _TETrace[1].asked
    /\ told = _TETrace[1].told
    /\ finished = _TETrace[1].finished
    /\ script = _TETrace[1].script
    /\ open = _TETrace[1].open
    /\ means = _TETrace[1].means
    /\ asks = _TETrace[1].asks
    /\ wrong = _TETrace[1].wrong
    /\ alone = _TETrace[1].alone
    /\ crashes = _TETrace[1].crashes
    /\ up = _TETrace[1].up
    /\ went = _TETrace[1].went
    /\ ledger = _TETrace[1].ledger
    /\ gen = _TETrace[1].gen
    /\ closes = _TETrace[1].closes
    /\ named = _TETrace[1].named
    /\ local = _TETrace[1].local
    /\ typed = _TETrace[1].typed
    /\ askedN = _TETrace[1].askedN
----

_next ==
    /\ \E i,j \in DOMAIN _TETrace:
        /\ \/ /\ j = i + 1
              /\ i = TLCGet("level")
        /\ hand  = _TETrace[i].hand
        /\ hand' = _TETrace[j].hand
        /\ fails  = _TETrace[i].fails
        /\ fails' = _TETrace[j].fails
        /\ written  = _TETrace[i].written
        /\ written' = _TETrace[j].written
        /\ shown  = _TETrace[i].shown
        /\ shown' = _TETrace[j].shown
        /\ asked  = _TETrace[i].asked
        /\ asked' = _TETrace[j].asked
        /\ told  = _TETrace[i].told
        /\ told' = _TETrace[j].told
        /\ finished  = _TETrace[i].finished
        /\ finished' = _TETrace[j].finished
        /\ script  = _TETrace[i].script
        /\ script' = _TETrace[j].script
        /\ open  = _TETrace[i].open
        /\ open' = _TETrace[j].open
        /\ means  = _TETrace[i].means
        /\ means' = _TETrace[j].means
        /\ asks  = _TETrace[i].asks
        /\ asks' = _TETrace[j].asks
        /\ wrong  = _TETrace[i].wrong
        /\ wrong' = _TETrace[j].wrong
        /\ alone  = _TETrace[i].alone
        /\ alone' = _TETrace[j].alone
        /\ crashes  = _TETrace[i].crashes
        /\ crashes' = _TETrace[j].crashes
        /\ up  = _TETrace[i].up
        /\ up' = _TETrace[j].up
        /\ went  = _TETrace[i].went
        /\ went' = _TETrace[j].went
        /\ ledger  = _TETrace[i].ledger
        /\ ledger' = _TETrace[j].ledger
        /\ gen  = _TETrace[i].gen
        /\ gen' = _TETrace[j].gen
        /\ closes  = _TETrace[i].closes
        /\ closes' = _TETrace[j].closes
        /\ named  = _TETrace[i].named
        /\ named' = _TETrace[j].named
        /\ local  = _TETrace[i].local
        /\ local' = _TETrace[j].local
        /\ typed  = _TETrace[i].typed
        /\ typed' = _TETrace[j].typed
        /\ askedN  = _TETrace[i].askedN
        /\ askedN' = _TETrace[j].askedN

\* Uncomment the ASSUME below to write the states of the error trace
\* to the given file in Json format. Note that you can pass any tuple
\* to `JsonSerialize`. For example, a sub-sequence of _TETrace.
    \* ASSUME
    \*     LET J == INSTANCE Json
    \*         IN J!JsonSerialize("MCRemoteChat_TTrace_1798332699.json", _TETrace)

=============================================================================

 Note that you can extract this module `MCRemoteChat_TEExpression`
  to a dedicated file to reuse `expression` (the module in the 
  dedicated `MCRemoteChat_TEExpression.tla` file takes precedence 
  over the module `MCRemoteChat_TEExpression` below).

---- MODULE MCRemoteChat_TEExpression ----
EXTENDS MCRemoteChat, Sequences, TLCExt, Toolbox, Naturals, TLC

expression == 
    [
        \* To hide variables of the `MCRemoteChat` spec from the error trace,
        \* remove the variables below.  The trace will be written in the order
        \* of the fields of this record.
        hand |-> hand
        ,fails |-> fails
        ,written |-> written
        ,shown |-> shown
        ,asked |-> asked
        ,told |-> told
        ,finished |-> finished
        ,script |-> script
        ,open |-> open
        ,means |-> means
        ,asks |-> asks
        ,wrong |-> wrong
        ,alone |-> alone
        ,crashes |-> crashes
        ,up |-> up
        ,went |-> went
        ,ledger |-> ledger
        ,gen |-> gen
        ,closes |-> closes
        ,named |-> named
        ,local |-> local
        ,typed |-> typed
        ,askedN |-> askedN
        
        \* Put additional constant-, state-, and action-level expressions here:
        \* ,_stateNumber |-> _TEPosition
        \* ,_handUnchanged |-> hand = hand'
        
        \* Format the `hand` variable as Json value.
        \* ,_handJson |->
        \*     LET J == INSTANCE Json
        \*     IN J!ToJson(hand)
        
        \* Lastly, you may build expressions over arbitrary sets of states by
        \* leveraging the _TETrace operator.  For example, this is how to
        \* count the number of times a spec variable changed up to the current
        \* state in the trace.
        \* ,_handModCount |->
        \*     LET F[s \in DOMAIN _TETrace] ==
        \*         IF s = 1 THEN 0
        \*         ELSE IF _TETrace[s].hand # _TETrace[s-1].hand
        \*             THEN 1 + F[s-1] ELSE F[s-1]
        \*     IN F[_TEPosition - 1]
    ]

=============================================================================



Parsing and semantic processing can take forever if the trace below is long.
 In this case, it is advised to uncomment the module below to deserialize the
 trace from a generated binary file.

\*
\*---- MODULE MCRemoteChat_TETrace ----
\*EXTENDS MCRemoteChat, IOUtils, TLC
\*
\*trace == IODeserialize("MCRemoteChat_TTrace_1798332699.bin", TRUE)
\*
\*=============================================================================
\*

---- MODULE MCRemoteChat_TETrace ----
EXTENDS MCRemoteChat, TLC

trace == 
    <<
    ([ledger |-> [n |-> 0, next |-> 1, kept |-> <<>>, pick |-> <<"none">>, letters |-> {}, tells |-> {}],means |-> <<<<"none">>, <<"none">>, <<"none">>>>,named |-> {a, b},went |-> <<<<"none">>, <<"none">>, <<"none">>>>,told |-> {},finished |-> {},crashes |-> 0,script |-> <<<<"code", a>>, <<"text">>, <<"use", a>>>>,closes |-> 0,local |-> (a :> <<>> @@ b :> <<>>),wrong |-> {},gen |-> (a :> 0 @@ b :> 0),typed |-> (a :> <<>> @@ b :> <<>> @@ <<"new", a, 1>> :> <<>> @@ <<"new", a, 2>> :> <<>> @@ <<"new", a, 3>> :> <<>> @@ <<"new", b, 1>> :> <<>> @@ <<"new", b, 2>> :> <<>> @@ <<"new", b, 3>> :> <<>>),alone |-> {},shown |-> {a, b},asked |-> {},asks |-> {},askedN |-> 0,written |-> 0,up |-> (a :> TRUE @@ b :> TRUE),fails |-> 0,open |-> (a :> {a} @@ b :> {b}),hand |-> (a :> <<>> @@ b :> <<>>)]),
    ([ledger |-> [n |-> 0, next |-> 1, kept |-> <<>>, pick |-> <<"none">>, letters |-> {}, tells |-> {}],means |-> <<<<"none">>, <<"none">>, <<"none">>>>,named |-> {a, b},went |-> <<<<"none">>, <<"none">>, <<"none">>>>,told |-> {},finished |-> {},crashes |-> 0,script |-> <<<<"code", a>>, <<"text">>, <<"use", a>>>>,closes |-> 0,local |-> (a :> <<>> @@ b :> <<>>),wrong |-> {},gen |-> (a :> 0 @@ b :> 0),typed |-> (a :> <<>> @@ b :> <<>> @@ <<"new", a, 1>> :> <<>> @@ <<"new", a, 2>> :> <<>> @@ <<"new", a, 3>> :> <<>> @@ <<"new", b, 1>> :> <<>> @@ <<"new", b, 2>> :> <<>> @@ <<"new", b, 3>> :> <<>>),alone |-> {},shown |-> {a, b},asked |-> {},asks |-> {},askedN |-> 0,written |-> 1,up |-> (a :> TRUE @@ b :> TRUE),fails |-> 0,open |-> (a :> {a} @@ b :> {b}),hand |-> (a :> <<>> @@ b :> <<>>)]),
    ([ledger |-> [n |-> 0, next |-> 1, kept |-> <<>>, pick |-> <<"none">>, letters |-> {}, tells |-> {}],means |-> <<<<"none">>, <<"none">>, <<"none">>>>,named |-> {a, b},went |-> <<<<"none">>, <<"none">>, <<"none">>>>,told |-> {},finished |-> {},crashes |-> 0,script |-> <<<<"code", a>>, <<"text">>, <<"use", a>>>>,closes |-> 0,local |-> (a :> <<>> @@ b :> <<>>),wrong |-> {},gen |-> (a :> 0 @@ b :> 0),typed |-> (a :> <<>> @@ b :> <<>> @@ <<"new", a, 1>> :> <<>> @@ <<"new", a, 2>> :> <<>> @@ <<"new", a, 3>> :> <<>> @@ <<"new", b, 1>> :> <<>> @@ <<"new", b, 2>> :> <<>> @@ <<"new", b, 3>> :> <<>>),alone |-> {},shown |-> {a, b},asked |-> {},asks |-> {},askedN |-> 0,written |-> 2,up |-> (a :> TRUE @@ b :> TRUE),fails |-> 0,open |-> (a :> {a} @@ b :> {b}),hand |-> (a :> <<>> @@ b :> <<>>)]),
    ([ledger |-> [n |-> 0, next |-> 1, kept |-> <<>>, pick |-> <<"none">>, letters |-> {}, tells |-> {}],means |-> <<<<"none">>, <<"none">>, <<"none">>>>,named |-> {a, b},went |-> <<<<"none">>, <<"none">>, <<"none">>>>,told |-> {},finished |-> {},crashes |-> 0,script |-> <<<<"code", a>>, <<"text">>, <<"use", a>>>>,closes |-> 0,local |-> (a :> <<>> @@ b :> <<>>),wrong |-> {},gen |-> (a :> 0 @@ b :> 0),typed |-> (a :> <<>> @@ b :> <<>> @@ <<"new", a, 1>> :> <<>> @@ <<"new", a, 2>> :> <<>> @@ <<"new", a, 3>> :> <<>> @@ <<"new", b, 1>> :> <<>> @@ <<"new", b, 2>> :> <<>> @@ <<"new", b, 3>> :> <<>>),alone |-> {},shown |-> {a, b},asked |-> {},asks |-> {},askedN |-> 0,written |-> 3,up |-> (a :> TRUE @@ b :> TRUE),fails |-> 0,open |-> (a :> {a} @@ b :> {b}),hand |-> (a :> <<>> @@ b :> <<>>)]),
    ([ledger |-> [n |-> 0, next |-> 1, kept |-> <<>>, pick |-> <<"none">>, letters |-> {}, tells |-> {}],means |-> <<<<"none">>, <<"none">>, <<"none">>>>,named |-> {a, b},went |-> <<<<"none">>, <<"none">>, <<"none">>>>,told |-> {},finished |-> {},crashes |-> 0,script |-> <<<<"code", a>>, <<"text">>, <<"use", a>>>>,closes |-> 0,local |-> (a :> <<[s |-> [n |-> 0, next |-> 1, kept |-> <<>>, pick |-> <<"none">>, letters |-> {}, tells |-> {}], up |-> (a :> TRUE @@ b :> TRUE), gen |-> (a :> 0 @@ b :> 0), open |-> (a :> {a} @@ b :> {b}), named |-> {a, b}, really |-> (a :> TRUE @@ b :> TRUE)]>> @@ b :> <<>>),wrong |-> {},gen |-> (a :> 0 @@ b :> 0),typed |-> (a :> <<>> @@ b :> <<>> @@ <<"new", a, 1>> :> <<>> @@ <<"new", a, 2>> :> <<>> @@ <<"new", a, 3>> :> <<>> @@ <<"new", b, 1>> :> <<>> @@ <<"new", b, 2>> :> <<>> @@ <<"new", b, 3>> :> <<>>),alone |-> {},shown |-> {a, b},asked |-> {},asks |-> {},askedN |-> 0,written |-> 3,up |-> (a :> TRUE @@ b :> TRUE),fails |-> 0,open |-> (a :> {a} @@ b :> {b}),hand |-> (a :> <<>> @@ b :> <<>>)]),
    ([ledger |-> [n |-> 1, next |-> 2, kept |-> <<>>, pick |-> <<"opening", 1>>, letters |-> {[m |-> 1, gen |-> 0, win |-> b, chat |-> <<"new", a, 1>>, state |-> "sent", make |-> TRUE]}, tells |-> {}],means |-> <<<<"none">>, <<"none">>, <<"none">>>>,named |-> {a, b},went |-> <<<<"new", a, 1>>, <<"none">>, <<"none">>>>,told |-> {},finished |-> {},crashes |-> 0,script |-> <<<<"code", a>>, <<"text">>, <<"use", a>>>>,closes |-> 0,local |-> (a :> <<>> @@ b :> <<>>),wrong |-> {},gen |-> (a :> 0 @@ b :> 0),typed |-> (a :> <<>> @@ b :> <<>> @@ <<"new", a, 1>> :> <<>> @@ <<"new", a, 2>> :> <<>> @@ <<"new", a, 3>> :> <<>> @@ <<"new", b, 1>> :> <<>> @@ <<"new", b, 2>> :> <<>> @@ <<"new", b, 3>> :> <<>>),alone |-> {},shown |-> {a, b},asked |-> {},asks |-> {},askedN |-> 0,written |-> 3,up |-> (a :> TRUE @@ b :> TRUE),fails |-> 0,open |-> (a :> {a} @@ b :> {b}),hand |-> (a :> <<>> @@ b :> <<>>)]),
    ([ledger |-> [n |-> 1, next |-> 2, kept |-> <<>>, pick |-> <<"opening", 1>>, letters |-> {[m |-> 1, gen |-> 0, win |-> b, chat |-> <<"new", a, 1>>, state |-> "sent", make |-> TRUE]}, tells |-> {}],means |-> <<<<"none">>, <<"none">>, <<"none">>>>,named |-> {a, b},went |-> <<<<"new", a, 1>>, <<"none">>, <<"none">>>>,told |-> {},finished |-> {},crashes |-> 0,script |-> <<<<"code", a>>, <<"text">>, <<"use", a>>>>,closes |-> 0,local |-> (a :> <<[s |-> [n |-> 1, next |-> 2, kept |-> <<>>, pick |-> <<"opening", 1>>, letters |-> {[m |-> 1, gen |-> 0, win |-> b, chat |-> <<"new", a, 1>>, state |-> "sent", make |-> TRUE]}, tells |-> {}], up |-> (a :> TRUE @@ b :> TRUE), gen |-> (a :> 0 @@ b :> 0), open |-> (a :> {a} @@ b :> {b}), named |-> {a, b}, really |-> (a :> TRUE @@ b :> TRUE)]>> @@ b :> <<>>),wrong |-> {},gen |-> (a :> 0 @@ b :> 0),typed |-> (a :> <<>> @@ b :> <<>> @@ <<"new", a, 1>> :> <<>> @@ <<"new", a, 2>> :> <<>> @@ <<"new", a, 3>> :> <<>> @@ <<"new", b, 1>> :> <<>> @@ <<"new", b, 2>> :> <<>> @@ <<"new", b, 3>> :> <<>>),alone |-> {},shown |-> {a, b},asked |-> {},asks |-> {},askedN |-> 0,written |-> 3,up |-> (a :> TRUE @@ b :> TRUE),fails |-> 0,open |-> (a :> {a} @@ b :> {b}),hand |-> (a :> <<>> @@ b :> <<>>)]),
    ([ledger |-> [n |-> 2, next |-> 3, kept |-> <<[m |-> 2, to |-> 0]>>, pick |-> <<"opening", 1>>, letters |-> {[m |-> 1, gen |-> 0, win |-> b, chat |-> <<"new", a, 1>>, state |-> "sent", make |-> TRUE]}, tells |-> {}],means |-> <<<<"none">>, <<"none">>, <<"none">>>>,named |-> {a, b},went |-> <<<<"new", a, 1>>, <<"none">>, <<"none">>>>,told |-> {},finished |-> {},crashes |-> 0,script |-> <<<<"code", a>>, <<"text">>, <<"use", a>>>>,closes |-> 0,local |-> (a :> <<>> @@ b :> <<>>),wrong |-> {},gen |-> (a :> 0 @@ b :> 0),typed |-> (a :> <<>> @@ b :> <<>> @@ <<"new", a, 1>> :> <<>> @@ <<"new", a, 2>> :> <<>> @@ <<"new", a, 3>> :> <<>> @@ <<"new", b, 1>> :> <<>> @@ <<"new", b, 2>> :> <<>> @@ <<"new", b, 3>> :> <<>>),alone |-> {},shown |-> {a, b},asked |-> {},asks |-> {},askedN |-> 0,written |-> 3,up |-> (a :> TRUE @@ b :> TRUE),fails |-> 0,open |-> (a :> {a} @@ b :> {b}),hand |-> (a :> <<>> @@ b :> <<>>)]),
    ([ledger |-> [n |-> 2, next |-> 3, kept |-> <<[m |-> 2, to |-> 0]>>, pick |-> <<"opening", 1>>, letters |-> {[m |-> 1, gen |-> 0, win |-> b, chat |-> <<"new", a, 1>>, state |-> "sent", make |-> TRUE]}, tells |-> {}],means |-> <<<<"none">>, <<"none">>, <<"none">>>>,named |-> {a, b},went |-> <<<<"new", a, 1>>, <<"none">>, <<"none">>>>,told |-> {},finished |-> {},crashes |-> 0,script |-> <<<<"code", a>>, <<"text">>, <<"use", a>>>>,closes |-> 0,local |-> (a :> <<[s |-> [n |-> 2, next |-> 3, kept |-> <<[m |-> 2, to |-> 0]>>, pick |-> <<"opening", 1>>, letters |-> {[m |-> 1, gen |-> 0, win |-> b, chat |-> <<"new", a, 1>>, state |-> "sent", make |-> TRUE]}, tells |-> {}], up |-> (a :> TRUE @@ b :> TRUE), gen |-> (a :> 0 @@ b :> 0), open |-> (a :> {a} @@ b :> {b}), named |-> {a, b}, really |-> (a :> TRUE @@ b :> TRUE)]>> @@ b :> <<>>),wrong |-> {},gen |-> (a :> 0 @@ b :> 0),typed |-> (a :> <<>> @@ b :> <<>> @@ <<"new", a, 1>> :> <<>> @@ <<"new", a, 2>> :> <<>> @@ <<"new", a, 3>> :> <<>> @@ <<"new", b, 1>> :> <<>> @@ <<"new", b, 2>> :> <<>> @@ <<"new", b, 3>> :> <<>>),alone |-> {},shown |-> {a, b},asked |-> {},asks |-> {},askedN |-> 0,written |-> 3,up |-> (a :> TRUE @@ b :> TRUE),fails |-> 0,open |-> (a :> {a} @@ b :> {b}),hand |-> (a :> <<>> @@ b :> <<>>)]),
    ([ledger |-> [n |-> 3, next |-> 4, kept |-> <<[m |-> 2, to |-> 0]>>, pick |-> <<"chat", a, 0, TRUE>>, letters |-> {[m |-> 1, gen |-> 0, win |-> b, chat |-> <<"new", a, 1>>, state |-> "sent", make |-> TRUE]}, tells |-> {}],means |-> <<<<"none">>, <<"none">>, <<"none">>>>,named |-> {a, b},went |-> <<<<"new", a, 1>>, <<"none">>, <<"none">>>>,told |-> {},finished |-> {},crashes |-> 0,script |-> <<<<"code", a>>, <<"text">>, <<"use", a>>>>,closes |-> 0,local |-> (a :> <<>> @@ b :> <<>>),wrong |-> {},gen |-> (a :> 0 @@ b :> 0),typed |-> (a :> <<>> @@ b :> <<>> @@ <<"new", a, 1>> :> <<>> @@ <<"new", a, 2>> :> <<>> @@ <<"new", a, 3>> :> <<>> @@ <<"new", b, 1>> :> <<>> @@ <<"new", b, 2>> :> <<>> @@ <<"new", b, 3>> :> <<>>),alone |-> {},shown |-> {a, b},asked |-> {},asks |-> {},askedN |-> 0,written |-> 3,up |-> (a :> TRUE @@ b :> TRUE),fails |-> 0,open |-> (a :> {a} @@ b :> {b}),hand |-> (a :> <<>> @@ b :> <<>>)]),
    ([ledger |-> [n |-> 3, next |-> 4, kept |-> <<[m |-> 2, to |-> 0]>>, pick |-> <<"chat", a, 0, TRUE>>, letters |-> {[m |-> 1, gen |-> 0, win |-> b, chat |-> <<"new", a, 1>>, state |-> "sent", make |-> TRUE]}, tells |-> {}],means |-> <<<<"none">>, <<"none">>, <<"none">>>>,named |-> {a, b},went |-> <<<<"new", a, 1>>, <<"none">>, <<"none">>>>,told |-> {},finished |-> {},crashes |-> 0,script |-> <<<<"code", a>>, <<"text">>, <<"use", a>>>>,closes |-> 0,local |-> (a :> <<[s |-> [n |-> 3, next |-> 4, kept |-> <<[m |-> 2, to |-> 0]>>, pick |-> <<"chat", a, 0, TRUE>>, letters |-> {[m |-> 1, gen |-> 0, win |-> b, chat |-> <<"new", a, 1>>, state |-> "sent", make |-> TRUE]}, tells |-> {}], up |-> (a :> TRUE @@ b :> TRUE), gen |-> (a :> 0 @@ b :> 0), open |-> (a :> {a} @@ b :> {b}), named |-> {a, b}, really |-> (a :> TRUE @@ b :> TRUE)]>> @@ b :> <<>>),wrong |-> {},gen |-> (a :> 0 @@ b :> 0),typed |-> (a :> <<>> @@ b :> <<>> @@ <<"new", a, 1>> :> <<>> @@ <<"new", a, 2>> :> <<>> @@ <<"new", a, 3>> :> <<>> @@ <<"new", b, 1>> :> <<>> @@ <<"new", b, 2>> :> <<>> @@ <<"new", b, 3>> :> <<>>),alone |-> {},shown |-> {a, b},asked |-> {},asks |-> {},askedN |-> 0,written |-> 3,up |-> (a :> TRUE @@ b :> TRUE),fails |-> 0,open |-> (a :> {a} @@ b :> {b}),hand |-> (a :> <<>> @@ b :> <<>>)]),
    ([ledger |-> [n |-> 4, next |-> 4, kept |-> <<>>, pick |-> <<"chat", a, 0, TRUE>>, letters |-> {[m |-> 1, gen |-> 0, win |-> b, chat |-> <<"new", a, 1>>, state |-> "sent", make |-> TRUE], [m |-> 2, gen |-> 0, win |-> a, chat |-> a, state |-> "sent", make |-> FALSE]}, tells |-> {}],means |-> <<<<"none">>, <<"none">>, <<"none">>>>,named |-> {a, b},went |-> <<<<"new", a, 1>>, <<"none">>, <<"none">>>>,told |-> {},finished |-> {},crashes |-> 0,script |-> <<<<"code", a>>, <<"text">>, <<"use", a>>>>,closes |-> 0,local |-> (a :> <<>> @@ b :> <<>>),wrong |-> {},gen |-> (a :> 0 @@ b :> 0),typed |-> (a :> <<>> @@ b :> <<>> @@ <<"new", a, 1>> :> <<>> @@ <<"new", a, 2>> :> <<>> @@ <<"new", a, 3>> :> <<>> @@ <<"new", b, 1>> :> <<>> @@ <<"new", b, 2>> :> <<>> @@ <<"new", b, 3>> :> <<>>),alone |-> {},shown |-> {a, b},asked |-> {},asks |-> {},askedN |-> 0,written |-> 3,up |-> (a :> TRUE @@ b :> TRUE),fails |-> 0,open |-> (a :> {a} @@ b :> {b}),hand |-> (a :> <<>> @@ b :> <<>>)]),
    ([ledger |-> [n |-> 5, next |-> 4, kept |-> <<>>, pick |-> <<"chat", a, 0, TRUE>>, letters |-> {[m |-> 1, gen |-> 0, win |-> b, chat |-> <<"new", a, 1>>, state |-> "sent", make |-> TRUE], [m |-> 2, gen |-> 0, win |-> a, chat |-> a, state |-> "taken", make |-> FALSE]}, tells |-> {}],means |-> <<<<"none">>, <<"none">>, <<"none">>>>,named |-> {a, b},went |-> <<<<"new", a, 1>>, <<"none">>, <<"none">>>>,told |-> {},finished |-> {},crashes |-> 0,script |-> <<<<"code", a>>, <<"text">>, <<"use", a>>>>,closes |-> 0,local |-> (a :> <<>> @@ b :> <<>>),wrong |-> {},gen |-> (a :> 0 @@ b :> 0),typed |-> (a :> <<>> @@ b :> <<>> @@ <<"new", a, 1>> :> <<>> @@ <<"new", a, 2>> :> <<>> @@ <<"new", a, 3>> :> <<>> @@ <<"new", b, 1>> :> <<>> @@ <<"new", b, 2>> :> <<>> @@ <<"new", b, 3>> :> <<>>),alone |-> {},shown |-> {a, b},asked |-> {},asks |-> {},askedN |-> 0,written |-> 3,up |-> (a :> TRUE @@ b :> TRUE),fails |-> 0,open |-> (a :> {a} @@ b :> {b}),hand |-> (a :> <<[m |-> 2, gen |-> 0, win |-> a, chat |-> a, state |-> "taken", make |-> FALSE]>> @@ b :> <<>>)]),
    ([ledger |-> [n |-> 5, next |-> 4, kept |-> <<>>, pick |-> <<"chat", a, 0, TRUE>>, letters |-> {[m |-> 1, gen |-> 0, win |-> b, chat |-> <<"new", a, 1>>, state |-> "sent", make |-> TRUE], [m |-> 2, gen |-> 0, win |-> a, chat |-> a, state |-> "taken", make |-> FALSE]}, tells |-> {}],means |-> <<<<"none">>, <<"none">>, <<"none">>>>,named |-> {a, b},went |-> <<<<"new", a, 1>>, <<"none">>, <<"none">>>>,told |-> {},finished |-> {},crashes |-> 0,script |-> <<<<"code", a>>, <<"text">>, <<"use", a>>>>,closes |-> 0,local |-> (a :> <<>> @@ b :> <<>>),wrong |-> {},gen |-> (a :> 0 @@ b :> 0),typed |-> (a :> <<2>> @@ b :> <<>> @@ <<"new", a, 1>> :> <<>> @@ <<"new", a, 2>> :> <<>> @@ <<"new", a, 3>> :> <<>> @@ <<"new", b, 1>> :> <<>> @@ <<"new", b, 2>> :> <<>> @@ <<"new", b, 3>> :> <<>>),alone |-> {},shown |-> {a, b},asked |-> {},asks |-> {},askedN |-> 0,written |-> 3,up |-> (a :> TRUE @@ b :> TRUE),fails |-> 0,open |-> (a :> {a} @@ b :> {b}),hand |-> (a :> <<[m |-> 2, gen |-> 0, win |-> a, chat |-> a, state |-> "typed", make |-> FALSE]>> @@ b :> <<>>)])
    >>
----


=============================================================================

---- CONFIG MCRemoteChat_TTrace_1798332699 ----
CONSTANTS
    a = a
    b = b
    Windows = { a , b }
    Script <- Three
    MaxCrashes = 0
    MaxCloses = 0
    Cas = TRUE
    HoldForNew = TRUE
    TellFirst = TRUE
    MaxFails = 0
    MaxAsks = 0
    LateStart = FALSE
    Learns = TRUE
    FreesFailed = TRUE
    Ties = FALSE
    Waits = TRUE
    SaysHow = TRUE
    a = a
    b = b

INVARIANT
    _inv

CHECK_DEADLOCK
    \* CHECK_DEADLOCK off because of PROPERTY or INVARIANT above.
    FALSE

INIT
    _init

NEXT
    _next

CONSTANT
    _TETrace <- _trace

ALIAS
    _expression
=============================================================================
\* Generated on Sun Dec 27 00:51:47 UTC 2026