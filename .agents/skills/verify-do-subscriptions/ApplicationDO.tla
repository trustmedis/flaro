------------------------------- MODULE ApplicationDO -------------------------------
EXTENDS Integers, FiniteSets

(***************************************************************************)
(* Model of the Flaro application Durable Object's subscription bookkeeping, *)
(* synced to apps/worker/src/do/application-do.ts (the ConnState/attachment  *)
(* split, ensureIndex lazy rebuild, and the drained flag that keeps closed   *)
(* sockets from resurrecting after disconnectAll).                           *)
(*                                                                          *)
(* Stores mirrored to code:                                                 *)
(*   attached   - ctx.getWebSockets() sockets that carry an attachment.      *)
(*                Server-closed sockets keep listing (with stale claims)     *)
(*                until their close event lands.                            *)
(*   closing    - sockets whose close was initiated (dropConnection or       *)
(*                disconnectAll) but whose webSocketClose has not run.       *)
(*   subs       - the logical subscription set <<conn, channel>> (the spec   *)
(*                truth of what live clients hold).                         *)
(*   persisted  - per-socket attachment claims; the only state surviving     *)
(*                hibernation.                                              *)
(*   live       - the in-memory fan-out index (conns + channelIndex).        *)
(*   awake      - FALSE while the DO is hibernated (live index dropped).     *)
(*   built      - indexBuilt: ensureIndex only rebuilds while FALSE.         *)
(*   drained    - set by disconnectAll: ensureIndex stays a no-op so         *)
(*                mid-close sockets cannot resurrect into the index. A new   *)
(*                fetch() connect clears it.                                *)
(*   enabled    - the routes' gate (app.status): the worker only forwards    *)
(*                WS connects to the DO while the app is active. Admin       *)
(*                disable clears it (together with disconnectAll); admin     *)
(*                enable sets it — it does no DO work, so drained stays      *)
(*                set until the next connect.                               *)
(*   violations - delivery mismatches counted at Publish.                   *)
(***************************************************************************)

CONSTANTS Conns, Channels

VARIABLES attached, closing, subs, persisted, live, awake, built, drained, enabled, violations

vars == <<attached, closing, subs, persisted, live, awake, built, drained, enabled, violations>>

ConnCh == Conns \X Channels

TypeOK ==
    /\ attached \subseteq Conns
    /\ closing \subseteq attached
    /\ subs \subseteq ConnCh
    /\ persisted \in [Conns -> SUBSET Channels]
    /\ live \subseteq ConnCh
    /\ awake \in BOOLEAN
    /\ built \in BOOLEAN
    /\ drained \in BOOLEAN
    /\ enabled \in BOOLEAN
    /\ violations \in Nat

Init ==
    /\ attached = {}
    /\ closing = {}
    /\ subs = {}
    /\ persisted = [c \in Conns |-> {}]
    /\ live = {}
    /\ awake = TRUE
    /\ built = FALSE
    /\ drained = FALSE
    /\ enabled = TRUE
    /\ violations = 0

(* fetch(): accepts the socket, writes a fresh attachment with no subs and
   clears drained. It does NOT set built — the next ensureIndex rebuilds the
   whole index and picks this socket up from its attachment, so hibernated
   survivors stay indexed. The enabled guard is the routes' gate: the worker
   refuses new connections on a disabled app, so fetch only runs while
   enabled — and it is also what revives a drained DO after re-enable. *)
Connect(c) ==
    /\ c \in Conns
    /\ c \notin attached
    /\ enabled
    /\ attached' = attached \cup {c}
    /\ persisted' = [persisted EXCEPT ![c] = {}]
    /\ drained' = FALSE
    /\ UNCHANGED <<closing, subs, live, awake, built, enabled, violations>>

(* ws.close() initiated by the DO (dropConnection on a send failure, or one
   socket inside disconnectAll): the conn leaves every index eagerly and its
   attachment claims are cleared, so a rebuild while the socket still lists
   cannot resurrect it. The socket keeps listing until the close event. *)
CloseStart(c) ==
    /\ c \in attached \ closing
    /\ closing' = closing \cup {c}
    /\ subs' = {p \in subs : p[1] # c}
    /\ live' = {p \in live : p[1] # c}
    /\ persisted' = [persisted EXCEPT ![c] = {}]
    /\ UNCHANGED <<attached, awake, built, drained, enabled, violations>>

(* webSocketClose: the socket leaves getWebSockets() and its attachment dies.
   The handler scrubs the conn from subs/live too, so a conn a rebuild
   resurrected while mid-close is still removed. Also covers client-initiated
   closes, which reach the same handler in one atomic step. *)
CloseFinish(c) ==
    /\ c \in attached
    /\ attached' = attached \ {c}
    /\ closing' = closing \ {c}
    /\ persisted' = [persisted EXCEPT ![c] = {}]
    /\ subs' = {p \in subs : p[1] # c}
    /\ live' = {p \in live : p[1] # c}
    /\ UNCHANGED <<awake, built, drained, enabled, violations>>

(* disconnectAll (admin app.disable): attachments cleared and ws.close() on
   every listed socket — they all enter closing with empty claims — then every
   index is cleared and drained blocks any rebuild that would resurrect them. *)
DisconnectAll ==
    /\ closing' = closing \cup attached
    /\ persisted' = [c \in Conns |-> {}]
    /\ subs' = {}
    /\ live' = {}
    /\ built' = TRUE
    /\ drained' = TRUE
    /\ enabled' = FALSE
    /\ UNCHANGED <<attached, awake, violations>>

(* admin app.enable: flips the routes' gate back on and nothing else — the
   drained DO is untouched until the first new connect clears it. *)
Enable ==
    /\ ~enabled
    /\ enabled' = TRUE
    /\ UNCHANGED <<attached, closing, subs, persisted, live, awake, built, drained, enabled, violations>>

(* ensureIndex: the lazy rebuild at the top of every handler. Rebuilds live
   from the attachments of sockets still listed — including mid-close ones,
   which is exactly what drained exists to prevent after disconnectAll.
   It never touches subs: logical subscriptions only change through client
   subscribe/unsubscribe and conn teardown. *)
Rebuild ==
    /\ awake
    /\ ~built
    /\ ~drained
    /\ built' = TRUE
    /\ live' = {p \in ConnCh : p[1] \in attached /\ p[2] \in persisted[p[1]]}
    /\ UNCHANGED <<attached, closing, subs, persisted, awake, drained, enabled, violations>>

(* The DO hibernates: the in-memory index is dropped and must be rebuilt on
   wake (built := FALSE); attachments keep each conn's subscription claims. *)
Hibernate ==
    /\ awake
    /\ awake' = FALSE
    /\ live' = {}
    /\ built' = FALSE
    /\ UNCHANGED <<attached, closing, subs, persisted, drained, enabled, violations>>

(* The DO wakes; the index stays empty until the first handler's ensureIndex
   (Rebuild) restores it from attachments. *)
Wake ==
    /\ ~awake
    /\ awake' = TRUE
    /\ UNCHANGED <<attached, closing, subs, persisted, live, built, drained, enabled, violations>>

(* Successful subscribe: logical set, attachment claims and live index all
   update together. Requires built — a message handler always runs
   ensureIndex first, and while drained conns lookup fails so nothing lands. *)
Subscribe(c, ch) ==
    /\ awake
    /\ built
    /\ ~drained
    /\ c \in attached \ closing
    /\ ch \in Channels
    /\ <<c, ch>> \notin subs
    /\ subs' = subs \cup {<<c, ch>>}
    /\ live' = live \cup {<<c, ch>>}
    /\ persisted' = [persisted EXCEPT ![c] = persisted[c] \cup {ch}]
    /\ UNCHANGED <<attached, closing, awake, built, drained, enabled, violations>>

Unsubscribe(c, ch) ==
    /\ awake
    /\ built
    /\ ~drained
    /\ c \in attached \ closing
    /\ <<c, ch>> \in subs
    /\ subs' = subs \ {<<c, ch>>}
    /\ live' = live \ {<<c, ch>>}
    /\ persisted' = [persisted EXCEPT ![c] = persisted[c] \ {ch}]
    /\ UNCHANGED <<attached, closing, awake, built, drained, enabled, violations>>

(* Fan-out: delivery targets are live, non-closing sockets. expected = the
   spec truth (subs held by live sockets); actual = what the live index would
   send to. A resurrected mid-close conn shows up in actual only; a lost
   survivor of hibernation in expected only. *)
Publish(ch) ==
    /\ awake
    /\ built
    /\ ch \in Channels
    /\ LET eligible == attached \ closing
           expected == {c \in eligible : <<c, ch>> \in subs}
           actual   == {c \in eligible : <<c, ch>> \in live}
       IN  /\ violations' = violations
              + Cardinality(expected \ actual)
              + Cardinality(actual \ expected)
           /\ UNCHANGED <<attached, closing, subs, persisted, live, awake, built, drained, enabled, violations>>

(* Spec truth for the fan-out index while awake. *)
DesiredLive == {<<c, ch>> \in subs : c \in attached \ closing}

(* The attachment must mirror the logical subscriptions of every listed
   connection — including closing ones: teardown clears their claims before
   the socket leaves, so persisted[c] = {} = their (removed) subs. *)
PersistedMatchesDesired ==
    \A c \in attached : persisted[c] = {ch \in Channels : <<c, ch>> \in subs}

(* While awake with a built index and not drained, the fan-out index must
   equal the logical subscriptions of live connections. *)
LiveMatchesDesired ==
    (awake /\ built /\ ~drained) => live = DesiredLive

(* After disconnectAll the index is dead: nothing subscribable survives. *)
DrainedMeansDead ==
    drained => live = {} /\ subs = {}

(* No publish ever delivered to the wrong set of connections. *)
NoDeliveryErrors == violations = 0

Next ==
    \/ \E c \in Conns : Connect(c)
    \/ \E c \in Conns : CloseStart(c)
    \/ \E c \in Conns : CloseFinish(c)
    \/ DisconnectAll
    \/ Enable
    \/ Rebuild
    \/ Hibernate
    \/ Wake
    \/ \E c \in Conns, ch \in Channels : Subscribe(c, ch)
    \/ \E c \in Conns, ch \in Channels : Unsubscribe(c, ch)
    \/ \E ch \in Channels : Publish(ch)

Spec == Init /\ [][Next]_vars
================================================================================
