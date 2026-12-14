
// ==========================================
// SMARTCARE SHIELD
// RESCUE MONITOR + AUTOMATIC RECOVERY V2
// ==========================================

(() => {

    // ======================================
    // CONFIGURATION
    // ======================================

    const DELAY_MS = 1000;
    const STALE_MS = 3000;

    const DISCONNECT_MS = 5000;
    const INITIAL_CONNECT_MS = 15000;

    const RECOVERY_TIMEOUT = 15000;
    const RECOVERY_COOLDOWN = 5000;

    const MAX_ATTEMPTS = 3;

    const mainVideo = $("liveVideo");
    const container = $("videoContainer");

    let activeSession = null;

    let observedStream = null;
    let lastFrame = null;
    let waitingSince = performance.now();

    let peerStates = new WeakMap();


    // ======================================
    // CREATE RESCUE MONITOR PANEL
    // ======================================

    const panel = document.createElement("section");

    panel.className = "panel";
    panel.style.marginTop = "20px";

    panel.innerHTML = `
        <h3>Rescue Monitor</h3>

        <p>
            Connection recovery and
            stale-video protection.
        </p>

        <div style="
            text-align:center;
            background:#080f1c;
            border:1px solid #223249;
            border-radius:10px;
            padding:24px;
        ">

            <h2 id="rescueState">OFFLINE</h2>

            <p id="rescueMessage">
                Waiting for session
            </p>

        </div>

        <div class="metric">
            <span>Frame Presentation Age</span>
            <strong id="rescueFrameAge">—</strong>
        </div>

        <div class="metric">
            <span>Stale Video Protection</span>
            <strong style="color:#43dbbd">
                ENABLED
            </strong>
        </div>

        <div class="metric">
            <span>Signaling Connection</span>
            <strong id="rescueSignaling">Offline</strong>
        </div>

        <div class="metric">
            <span>Automatic Recovery</span>
            <strong id="rescueAutomatic">—</strong>
        </div>

        <div class="metric">
            <span>Recovery Attempts</span>
            <strong id="rescueAttempts">0</strong>
        </div>

        <h4>Participant Connection Status</h4>

        <div id="rescuePeers"></div>

        <h4>Recovery Event Log</h4>

        <div id="rescueLog" style="
            background:#080f1c;
            padding:12px;
            max-height:220px;
            overflow-y:auto;
            border-radius:8px;
            font-size:12px;
        ">
            Waiting for events.
        </div>
    `;

    $("riskValue")
        .closest(".panel")
        .after(panel);


    // ======================================
    // STALE VIDEO PROTECTION OVERLAY
    // ======================================

    const shield = document.createElement("div");

    Object.assign(shield.style, {

        position: "absolute",
        inset: "0",
        zIndex: "100",
        display: "none",
        background: "#080f1c",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        textAlign: "center",
        padding: "20px",
        pointerEvents: "auto"

    });

    shield.innerHTML = `
        <div style="
            font-size:42px;
            color:#ff8181;
        ">⚠</div>

        <h2 id="shieldTitle"
            style="color:#ff8181">
            VIDEO FEED STALE
        </h2>

        <p id="shieldMessage"
            style="color:#b7c7d8">
            Waiting for fresh video.
        </p>
    `;

    container.appendChild(shield);


    // ======================================
    // FRAME DELAY WARNING
    // ======================================

    const delayBanner = document.createElement("div");

    Object.assign(delayBanner.style, {

        position: "absolute",
        top: "10px",
        left: "10px",
        right: "10px",
        zIndex: "99",
        display: "none",
        padding: "10px",
        background: "#62451e",
        color: "#ffdd9a",
        borderRadius: "6px",
        textAlign: "center",
        pointerEvents: "none"

    });

    delayBanner.textContent =
        "WARNING — VIDEO FRAME DELAY";

    container.appendChild(delayBanner);


    // ======================================
    // EVENT LOG
    // ======================================

    const events = [];

    function log(message) {

        document.dispatchEvent(
            new CustomEvent(
                "smartshield:rescue-event",
                {
                    detail: { message }
                }
            )
        );

        events.unshift({

            time: new Date().toLocaleTimeString(),
            message

        });

        if (events.length > 50) {

            events.pop();

        }

        const target = $("rescueLog");

        target.replaceChildren();

        for (const event of events) {

            const row = document.createElement("p");

            row.style.margin = "5px 0";

            row.textContent =
                "[" + event.time + "] "
                + event.message;

            target.appendChild(row);

        }

    }


    // ======================================
    // PARTICIPANT RECOVERY STATE
    // ======================================

    function getState(peer) {

        if (!peerStates.has(peer.pc)) {

            peerStates.set(peer.pc, {

                attempts: 0,

                badSince: null,

                createdAt: performance.now(),

                restartId: null,

                startedAt: 0,

                answered: false,

                nextAttempt: 0,

                busy: false,

                exhausted: false,

                healthySince: null

            });

        }

        return peerStates.get(peer.pc);

    }


    function participantName(id) {

        return currentSession
            ?.participants
            ?.find(person => person.id === id)
            ?.name || "Participant";

    }


    function signalingAvailable() {

        return Boolean(

            socket
            && socket.readyState === WebSocket.OPEN

        );

    }


    function connectionHealthy(pc) {

        return (

            pc.connectionState === "connected"

            && (

                pc.iceConnectionState === "connected"

                || pc.iceConnectionState === "completed"

            )

        );

    }


    function connectionFailed(pc) {

        return (

            pc.connectionState === "failed"

            || pc.iceConnectionState === "failed"

        );

    }


    function stillCurrent(session, id, peer) {

        return (

            currentSession === session

            && peers.get(id) === peer

            && peer.pc.signalingState !== "closed"

        );

    }


    // ======================================
    // VIDEO FRAME MONITOR
    // ======================================

    function resetFrameMonitor() {

        observedStream = mainVideo.srcObject;

        lastFrame = null;

        waitingSince = performance.now();

    }


    function onVideoFrame(now) {

        if (observedStream !== mainVideo.srcObject) {

            resetFrameMonitor();

        }

        if (

            currentSession

            && mainVideo.srcObject

            && !document.hidden

            && !mainVideo.paused

        ) {

            lastFrame = now;

        }

        mainVideo.requestVideoFrameCallback(
            onVideoFrame
        );

    }


    const frameMonitorSupported =

        typeof mainVideo.requestVideoFrameCallback
        === "function";


    if (frameMonitorSupported) {

        mainVideo.requestVideoFrameCallback(
            onVideoFrame
        );

    }


    // ======================================
    // VIDEO PROTECTION
    // ======================================

    let previousVideoState = "";


    function showShield(title, message) {

        shield.style.display = "flex";

        $("shieldTitle").textContent = title;

        $("shieldMessage").textContent = message;

        delayBanner.style.display = "none";

    }


    function hideShield() {

        shield.style.display = "none";

        delayBanner.style.display = "none";

    }


    function updateVideoProtection() {

        if (observedStream !== mainVideo.srcObject) {

            resetFrameMonitor();

        }


        if (!currentSession) {

            hideShield();

            $("rescueFrameAge").textContent = "—";

            previousVideoState = "";

            return "OFFLINE";

        }


        // Host camera preview remains unchanged.

        if (currentSession.role === "host") {

            hideShield();

            $("rescueFrameAge").textContent =

                lastFrame === null || document.hidden

                    ? "—"

                    : Math.round(

                        performance.now() - lastFrame

                    ) + " ms";

            return "HOST MONITORING";

        }


        if (!frameMonitorSupported) {

            showShield(

                "FRAME MONITOR UNAVAILABLE",

                "This browser cannot verify "
                + "fresh video presentation."

            );

            return "UNVERIFIED";

        }


        if (document.hidden) {

            $("rescueFrameAge").textContent = "—";

            return "BACKGROUND";

        }


        const now = performance.now();

        const age = lastFrame === null

            ? null

            : Math.max(0, now - lastFrame);


        $("rescueFrameAge").textContent =

            age === null

                ? "—"

                : age < 1000

                    ? Math.round(age) + " ms"

                    : (age / 1000).toFixed(1) + " s";


        const peer = [...peers.values()][0];

        let status;


        // ==================================
        // CONNECTION INTERRUPTED
        // ==================================

        if (

            !peer

            || !connectionHealthy(peer.pc)

        ) {

            showShield(

                "VIDEO CONNECTION INTERRUPTED",

                "Waiting for the media connection "
                + "to recover."

            );

            status = "DISCONNECTED";

        }


        // ==================================
        // WAITING FOR FIRST FRESH FRAME
        // ==================================

        else if (lastFrame === null) {

            status =

                now - waitingSince >= STALE_MS

                    ? "STALE VIDEO"

                    : "WAITING FOR VIDEO";

            showShield(

                status,

                "Waiting for a newly presented frame."

            );

        }


        // ==================================
        // STALE VIDEO
        // ==================================

        else if (age >= STALE_MS) {

            showShield(

                "VIDEO FEED STALE",

                "Previous frame hidden. "
                + "Waiting for fresh video."

            );

            status = "STALE VIDEO";

        }


        // ==================================
        // DELAYED VIDEO
        // ==================================

        else if (age >= DELAY_MS) {

            hideShield();

            delayBanner.style.display = "block";

            status = "DELAYED";

        }


        // ==================================
        // LIVE VIDEO
        // ==================================

        else {

            hideShield();

            status = "LIVE";

        }


        // ==================================
        // IMPROVED EVENT LOGGING
        //
        // Suppress temporary waiting events
        // caused by switching browser tabs.
        //
        // Video protection remains active.
        // ==================================

        const briefWaiting =

            status === "WAITING FOR VIDEO"

            && now - waitingSince < DELAY_MS;


        if (

            !briefWaiting

            && status !== previousVideoState

        ) {

            log("Receiver video: " + status);

            previousVideoState = status;

        }

        return status;

    }


    // ======================================
    // PREPARE ICE DESCRIPTION
    // ======================================

    async function prepareDescription(
        pc,
        description
    ) {

        const oldHandler = pc.onicecandidate;

        pc.onicecandidate = null;

        try {

            await pc.setLocalDescription(
                description
            );


            if (pc.iceGatheringState !== "complete") {

                await new Promise(resolve => {

                    let timer;

                    function finish() {

                        clearTimeout(timer);

                        pc.removeEventListener(

                            "icegatheringstatechange",

                            check

                        );

                        resolve();

                    }


                    function check() {

                        if (

                            pc.iceGatheringState
                            === "complete"

                            || pc.signalingState
                            === "closed"

                        ) {

                            finish();

                        }

                    }


                    pc.addEventListener(

                        "icegatheringstatechange",

                        check

                    );


                    timer = setTimeout(
                        finish,
                        3000
                    );

                    check();

                });

            }


            return {

                type: pc.localDescription.type,

                sdp: pc.localDescription.sdp

            };

        } finally {

            pc.onicecandidate = oldHandler;

        }

    }


    // ======================================
    // AUTOMATIC OR MANUAL ICE RESTART
    // ======================================

    async function attemptRecovery(

        id,

        peer,

        reason = "AUTOMATIC"

    ) {

        if (currentSession?.role !== "host") return;

        const session = currentSession;

        const pc = peer.pc;

        const state = getState(peer);

        const now = performance.now();


        if (

            !signalingAvailable()

            || state.busy

            || state.restartId

            || state.attempts >= MAX_ATTEMPTS

            || now < state.nextAttempt

            || pc.signalingState !== "stable"

        ) return;


        state.busy = true;

        state.attempts++;

        state.startedAt = now;

        state.answered = false;

        state.healthySince = null;

        state.restartId = crypto.randomUUID();

        const restartId = state.restartId;


        // Distinguish manual and automatic recovery.

        log(

            participantName(id)

            + ": " + reason

            + " ICE restart attempt "

            + state.attempts

            + "/" + MAX_ATTEMPTS

        );


        try {

            const offer = await pc.createOffer({

                iceRestart: true

            });


            if (!stillCurrent(session, id, peer)) {

                return;

            }


            const description =

                await prepareDescription(
                    pc,
                    offer
                );


            if (!stillCurrent(session, id, peer)) {

                return;

            }


            if (!signalingAvailable()) {

                throw new Error(
                    "Signaling unavailable"
                );

            }


            sendSignal(

                "offer",

                id,

                {

                    ...description,

                    rescueRestart: restartId

                }

            );


            state.startedAt = performance.now();


        } catch (error) {

            log(

                participantName(id)

                + ": Recovery error — "

                + error.message

            );


            if (

                stillCurrent(session, id, peer)

                && pc.signalingState
                    === "have-local-offer"

            ) {

                try {

                    await pc.setLocalDescription({

                        type: "rollback"

                    });

                } catch {}

            }


            state.restartId = null;

            state.answered = false;

            state.nextAttempt =

                performance.now()

                + RECOVERY_COOLDOWN;


        } finally {

            state.busy = false;

        }

    }


    // ======================================
    // HANDLE RECOVERY SIGNALS
    // ======================================

    const originalHandleSignal = handleSignal;


    handleSignal = async function(message) {

        const payload = message.payload;

        const id = message.sender;


        // ==================================
        // VIEWER RECEIVES RECOVERY OFFER
        // ==================================

        if (

            message.type === "offer"

            && typeof payload?.rescueRestart
                === "string"

        ) {

            if (currentSession?.role !== "viewer") {

                return;

            }


            const session = currentSession;

            const peer = peers.get(id);

            if (!peer) return;

            const pc = peer.pc;


            if (pc.signalingState !== "stable") {

                log(

                    "Recovery offer received "

                    + "while signaling was busy."

                );

                return;

            }


            log(

                "Host requested connection recovery."

            );


            try {

                await pc.setRemoteDescription({

                    type: "offer",

                    sdp: payload.sdp

                });


                const answer =

                    await pc.createAnswer();


                const description =

                    await prepareDescription(
                        pc,
                        answer
                    );


                if (

                    !stillCurrent(session, id, peer)

                    || !signalingAvailable()

                ) return;


                sendSignal(

                    "answer",

                    id,

                    {

                        ...description,

                        rescueAnswer:

                            payload.rescueRestart

                    }

                );


                log("Recovery answer sent.");


            } catch (error) {

                log(

                    "Recovery answer failed: "

                    + error.message

                );

            }

            return;

        }


        // ==================================
        // HOST RECEIVES RECOVERY ANSWER
        // ==================================

        if (

            message.type === "answer"

            && typeof payload?.rescueAnswer
                === "string"

        ) {

            if (currentSession?.role !== "host") {

                return;

            }


            const peer = peers.get(id);

            if (!peer) return;

            const state = getState(peer);

            const pc = peer.pc;


            if (

                state.restartId
                    !== payload.rescueAnswer

                || pc.signalingState
                    !== "have-local-offer"

            ) return;


            try {

                await pc.setRemoteDescription({

                    type: "answer",

                    sdp: payload.sdp

                });


                state.answered = true;


                log(

                    participantName(id)

                    + ": Recovery answer accepted."

                );


            } catch (error) {

                log(

                    "Recovery answer error: "

                    + error.message

                );

            }

            return;

        }


        // Preserve existing signaling and encryption.

        return originalHandleSignal(message);

    };


    // ======================================
    // RESTORE RECEIVER VIDEO
    // ======================================

    function restoreReceiverVideo() {

        if (

            currentSession?.role !== "viewer"

            || mainVideo.srcObject

        ) return;


        const peer = [...peers.values()][0];


        if (

            !peer

            || !connectionHealthy(peer.pc)

        ) return;


        const receiver =

            peer.pc.getReceivers().find(

                item =>

                    item.track?.kind === "video"

                    && item.track.readyState === "live"

                    && !item.track.muted

            );


        if (receiver) {

            resetFrameMonitor();

            showVideo(

                new MediaStream([receiver.track])

            );

            log("Receiver video reattached.");

        }

    }


    // ======================================
    // RECOVERY TIMEOUT HANDLER
    // ======================================

    async function finishTimedOutAttempt(

        id,

        peer,

        state

    ) {

        if (state.busy) return;

        state.busy = true;


        try {

            if (

                peer.pc.signalingState
                === "have-local-offer"

            ) {

                await peer.pc.setLocalDescription({

                    type: "rollback"

                });

            }


        } catch (error) {

            log(

                "Recovery rollback unavailable: "

                + error.message

            );


        } finally {

            state.restartId = null;

            state.answered = false;

            state.nextAttempt =

                performance.now()

                + RECOVERY_COOLDOWN;

            state.healthySince = null;

            state.busy = false;

        }


        log(

            participantName(id)

            + ": Recovery attempt timed out."

        );


        if (state.attempts >= MAX_ATTEMPTS) {

            state.exhausted = true;


            log(

                participantName(id)

                + ": Automatic recovery limit reached."

            );

        }

    }


    // ======================================
    // AUTOMATIC RECOVERY CONTROLLER
    // ======================================

    function monitorPeer(id, peer) {

        const state = getState(peer);

        const pc = peer.pc;

        const now = performance.now();


        if (state.busy) return;


        // ==================================
        // CHECK PENDING RECOVERY
        // ==================================

        if (state.restartId) {

            if (

                state.answered

                && connectionHealthy(pc)

                && pc.signalingState === "stable"

            ) {

                if (state.healthySince === null) {

                    state.healthySince = now;

                }


                if (

                    now - state.healthySince >= 2000

                ) {

                    log(

                        participantName(id)

                        + ": Media connection recovered."

                    );


                    state.restartId = null;

                    state.answered = false;

                    state.badSince = null;

                    state.attempts = 0;

                    state.exhausted = false;

                }


            } else {

                state.healthySince = null;

            }


            if (

                state.restartId

                && now - state.startedAt
                    >= RECOVERY_TIMEOUT

            ) {

                finishTimedOutAttempt(

                    id,

                    peer,

                    state

                );

            }

            return;

        }


        // ==================================
        // HEALTHY CONNECTION
        // ==================================

        if (connectionHealthy(pc)) {

            if (state.badSince !== null) {

                log(

                    participantName(id)

                    + ": Connection restored."

                );

            }


            state.badSince = null;

            state.attempts = 0;

            state.exhausted = false;

            return;

        }


        if (state.badSince === null) {

            state.badSince = now;

        }


        // ==================================
        // DETECT CONNECTION FAILURE
        // ==================================

        const disconnected =

            pc.connectionState === "disconnected"

            || pc.iceConnectionState === "disconnected";


        const slowConnection =

            (

                pc.connectionState === "new"

                || pc.connectionState === "connecting"

            )

            && now - state.createdAt
                >= INITIAL_CONNECT_MS;


        const recoveryNeeded =

            connectionFailed(pc)

            || slowConnection

            || (

                disconnected

                && now - state.badSince
                    >= DISCONNECT_MS

            );


        if (!recoveryNeeded) return;


        // ==================================
        // LIMIT RECOVERY ATTEMPTS
        // ==================================

        if (state.attempts >= MAX_ATTEMPTS) {

            state.exhausted = true;

            return;

        }


        if (signalingAvailable()) {

            attemptRecovery(

                id,

                peer,

                "AUTOMATIC"

            );

        }

    }


    // ======================================
    // PARTICIPANT RECOVERY DASHBOARD
    // ======================================

    function renderPeers() {

        const list = $("rescuePeers");

        list.replaceChildren();


        let attempts = 0;

        let recovering = false;

        let exhausted = false;


        if (!peers.size) {

            list.textContent =

                "No connected participants.";

        }


        for (const [id, peer] of peers) {

            const state = getState(peer);


            attempts += state.attempts;


            recovering ||= Boolean(

                state.restartId || state.busy

            );


            exhausted ||= state.exhausted;


            const row =

                document.createElement("div");

            row.className = "metric";


            const label =

                document.createElement("span");


            label.textContent =

                participantName(id)

                + " | "

                + peer.pc.connectionState.toUpperCase();


            const button =

                document.createElement("button");


            button.textContent =

                state.restartId || state.busy

                    ? "Recovering..."

                    : state.exhausted

                        ? "Retry Recovery"

                        : "Restart Connection";


            button.disabled =

                currentSession?.role !== "host"

                || !signalingAvailable()

                || state.busy

                || Boolean(state.restartId)

                || peer.pc.signalingState !== "stable";


            // ==================================
            // MANUAL RECOVERY
            // ==================================

            button.onclick = () => {

                if (state.exhausted) {

                    state.attempts = 0;

                    state.exhausted = false;

                }


                state.nextAttempt = 0;


                attemptRecovery(

                    id,

                    peer,

                    "MANUAL"

                );

            };


            row.append(label, button);

            list.appendChild(row);

        }


        $("rescueAttempts").textContent = attempts;


        return {

            recovering,

            exhausted

        };

    }


    // ======================================
    // DISPLAY RESCUE STATUS
    // ======================================

    function displayStatus(

        name,

        message,

        color

    ) {

        $("rescueState").textContent = name;

        $("rescueState").style.color = color;

        $("rescueMessage").textContent = message;

    }


    // ======================================
    // RESET BETWEEN SESSIONS
    // ======================================

    function syncSession() {

        if (activeSession === currentSession) return;


        activeSession = currentSession;

        peerStates = new WeakMap();

        previousVideoState = "";


        resetFrameMonitor();


        events.length = 0;


        $("rescueLog").textContent =

            "Waiting for events.";


        hideShield();


        if (currentSession) {

            log("Rescue monitor activated.");

        }

    }


    // ======================================
    // MAIN MONITORING LOOP
    // ======================================

    function monitor() {

        syncSession();


        $("rescueSignaling").textContent =

            signalingAvailable()

                ? "Connected"

                : "Offline";


        $("rescueAutomatic").textContent =

            currentSession?.role === "host"

                ? "Enabled"

                : currentSession?.role === "viewer"

                    ? "Host managed"

                    : "—";


        // ==================================
        // OFFLINE
        // ==================================

        if (!currentSession) {

            updateVideoProtection();

            renderPeers();


            displayStatus(

                "OFFLINE",

                "Waiting for session.",

                "#8da2ba"

            );

            return;

        }


        // ==================================
        // ROLE-SPECIFIC MONITORING
        // ==================================

        if (currentSession.role === "host") {

            for (const [id, peer] of peers) {

                monitorPeer(id, peer);

            }

        } else {

            restoreReceiverVideo();

        }


        const videoState = updateVideoProtection();

        const recovery = renderPeers();


        // ==================================
        // SIGNALING LOST
        // ==================================

        if (!signalingAvailable()) {

            displayStatus(

                "SIGNALING LOST",

                "Automatic media recovery is unavailable.",

                "#ff8181"

            );

        }


        // ==================================
        // RECOVERY FAILED
        // ==================================

        else if (recovery.exhausted) {

            displayStatus(

                "RECOVERY FAILED",

                "Retry recovery or start a new session.",

                "#ff8181"

            );

        }


        // ==================================
        // RECOVERY IN PROGRESS
        // ==================================

        else if (recovery.recovering) {

            displayStatus(

                "RECOVERING",

                "Repairing the WebRTC connection.",

                "#6199e8"

            );

        }


        // ==================================
        // WAITING FOR PARTICIPANTS
        // ==================================

        else if (!peers.size) {

            displayStatus(

                "WAITING",

                "Waiting for participant.",

                "#8da2ba"

            );

        }


        // ==================================
        // VIEWER STATUS
        // ==================================

        else if (currentSession.role === "viewer") {

            if (videoState === "LIVE") {

                displayStatus(

                    "LIVE",

                    "Fresh video frames presented.",

                    "#43dbbd"

                );

            }


            else if (videoState === "DELAYED") {

                displayStatus(

                    "DELAYED",

                    "Video frames are arriving slowly.",

                    "#e9b86a"

                );

            }


            else if (videoState === "BACKGROUND") {

                displayStatus(

                    "BACKGROUND",

                    "Frame presentation will be verified "
                    + "when this tab becomes visible.",

                    "#8da2ba"

                );

            }


            else {

                displayStatus(

                    videoState,

                    "Waiting for verified frame presentation.",

                    "#ff8181"

                );

            }

        }


        // ==================================
        // HOST STATUS
        // ==================================

        else {

            const allHealthy =

                [...peers.values()].every(

                    peer => connectionHealthy(peer.pc)

                );


            displayStatus(

                allHealthy

                    ? "CONNECTED"

                    : "CONNECTION INTERRUPTED",

                allHealthy

                    ? "All media connections established."

                    : "Monitoring connection recovery.",

                allHealthy

                    ? "#43dbbd"

                    : "#e9b86a"

            );

        }

    }


    // ======================================
    // TAB VISIBILITY PROTECTION
    // ======================================

    document.addEventListener(

        "visibilitychange",

        () => {

            resetFrameMonitor();


            if (currentSession?.role === "viewer") {

                showShield(

                    "VERIFYING VIDEO",

                    "Waiting for a fresh frame."

                );

            }


            monitor();

        }

    );


    // ======================================
    // START RESCUE MONITOR
    // ======================================

    setInterval(monitor, 250);

    monitor();

})();

