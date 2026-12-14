
// ==========================================
// SMARTCARE SHIELD
// INTELLIGENT NETWORK RISK CONTROLLER
// ==========================================

(() => {

    const INTERVAL = 2000;

    const PROFILES = [
        "balanced",
        "priority",
        "degraded",
        "critical"
    ];

    let activeSession = null;
    let busy = false;

    let previous = new WeakMap();

    let appliedFloor = 0;
    let candidateFloor = 0;
    let candidateCount = 0;

    let lastSample = -Infinity;


    // ======================================
    // CREATE RISK DASHBOARD
    // ======================================

    const panel = document.createElement("section");

    panel.className = "panel";

    panel.style.marginTop = "20px";

    panel.innerHTML = `
        <h3>Intelligent Risk Controller</h3>

        <p>LIVE NETWORK RISK — NONCLINICAL</p>

        <div style="
            text-align:center;
            padding:25px;
            background:#080f1c;
            border:1px solid #223249;
            border-radius:12px;
        ">

            <div id="riskValue" style="
                font-size:58px;
                font-weight:bold;
                color:#43dbbd;
            ">—</div>

            <p>NETWORK RISK / 100</p>

            <div style="
                height:10px;
                background:#223249;
                border-radius:8px;
                overflow:hidden;
            ">

                <div id="riskBar" style="
                    height:100%;
                    width:0%;
                    background:#43dbbd;
                    transition:width .5s;
                "></div>

            </div>

            <h3 id="riskLevel">OFFLINE</h3>

        </div>

        <div class="metric">
            <span>Telemetry Source</span>
            <strong>LIVE WebRTC</strong>
        </div>

        <div class="metric">
            <span>Measurement Coverage</span>
            <strong id="riskCoverage">—</strong>
        </div>

        <div class="metric">
            <span>Monitored Participant</span>
            <strong id="riskPeer">—</strong>
        </div>

        <div class="metric">
            <span>Frame Delivery</span>
            <strong id="riskFrames">—</strong>
        </div>

        <div class="metric">
            <span>Recommended Minimum Adaptation</span>
            <strong id="riskRecommendation">—</strong>
        </div>

        <div class="metric">
            <span>Controller Action</span>
            <strong id="riskAction">—</strong>
        </div>

        <h4>Active Warnings</h4>

        <div id="riskWarnings">
            Waiting for session.
        </div>

    `;

    $("adaptiveMode")
        .closest(".panel")
        .after(panel);


    // ======================================
    // MATHEMATICAL UTILITIES
    // ======================================

    function valid(value) {

        return Number.isFinite(value)
            && value >= 0;

    }

    function clamp(value) {

        return Math.max(0, Math.min(1, value));

    }

    function calculateRisk(data) {

        const factors = [

            {
                value: data.loss,
                weight: 0.35,
                severity: v => clamp(v / 10)
            },

            {
                value: data.rtt,
                weight: 0.25,
                severity: v =>
                    clamp((v - 50) / 250)
            },

            {
                value: data.jitter,
                weight: 0.15,
                severity: v =>
                    clamp((v - 20) / 80)
            },

            {
                value: data.bandwidth,
                weight: 0.25,
                severity: v =>
                    clamp((2.5 - v) / 2.1)
            }

        ];

        let total = 0;
        let weight = 0;
        let count = 0;

        for (const factor of factors) {

            if (!valid(factor.value)) continue;

            total += factor.weight
                * factor.severity(factor.value);

            weight += factor.weight;

            count++;

        }

        return {

            score: count >= 2

                ? Math.round(100 * total / weight)

                : null,

            count,

            coverage: Math.round(weight * 100)

        };

    }


    // ======================================
    // CLASSIFY NETWORK RISK
    // ======================================

    function classify(score) {

        if (score === null) {

            return {
                name: "INSUFFICIENT DATA",
                color: "#8da2ba"
            };

        }

        if (score < 25) {

            return {
                name: "NORMAL",
                color: "#43dbbd"
            };

        }

        if (score < 50) {

            return {
                name: "MONITORING",
                color: "#e9b86a"
            };

        }

        if (score < 75) {

            return {
                name: "DEGRADED",
                color: "#fb923c"
            };

        }

        return {
            name: "CRITICAL",
            color: "#ff8181"
        };

    }


    // ======================================
    // READ ACTUAL WEBRTC STATISTICS
    // ======================================

    async function readPeer(id, peer, role) {

        const host = role === "host";

        const report = await peer.pc.getStats();

        const all = [...report.values()];

        const media = all.filter(item =>

            item.type === (
                host
                    ? "outbound-rtp"
                    : "inbound-rtp"
            )

            && (item.kind || item.mediaType)
                === "video"

            && !/rtx|red|fec/i.test(
                report.get(item.codecId)?.mimeType || ""
            )

        ).sort((a, b) =>

            (b.bytesSent || b.bytesReceived || 0)
            - (a.bytesSent || a.bytesReceived || 0)

        )[0];


        const transport =

            report.get(media?.transportId)

            || all.find(item =>

                item.type === "transport"

                && item.selectedCandidatePairId

            );


        const pair = report.get(
            transport?.selectedCandidatePairId
        );


        let receiver = host

            ? (
                report.get(media?.remoteId)

                || all.find(item =>

                    item.type === "remote-inbound-rtp"

                    && item.localId === media?.id

                )
            )

            : media;


        const old = previous.get(peer.pc);

        const now = performance.now();


        // ==================================
        // REMOTE REPORT FRESHNESS
        // ==================================

        let feedbackAt = now;

        const feedbackStamp = receiver?.timestamp;

        if (
            host
            && old?.feedbackStamp === feedbackStamp
            && old?.receiverId === receiver?.id
        ) {

            feedbackAt = old.feedbackAt;

        }

        if (
            host
            && (
                !cameraTrack?.enabled
                || now - feedbackAt > 8000
            )
        ) {

            receiver = null;

        }


        // ==================================
        // NETWORK VALUES
        // ==================================

        const estimate = host

            ? pair?.availableOutgoingBitrate

            : pair?.availableIncomingBitrate;


        const data = {

            id,

            bandwidth: valid(estimate)

                ? estimate / 1000000
                : null,

            rtt: valid(pair?.currentRoundTripTime)

                ? pair.currentRoundTripTime * 1000
                : null,

            jitter: valid(receiver?.jitter)

                ? receiver.jitter * 1000
                : null,

            loss: null,

            frameStatus: "Unavailable"

        };


        // Host uses remote receiver feedback.

        if (
            host
            && valid(receiver?.fractionLost)
            && receiver.fractionLost <= 1
        ) {

            data.loss =
                receiver.fractionLost * 100;

        }


        // Viewer calculates interval packet loss.

        if (
            !host
            && media
            && old?.media?.id === media.id
        ) {

            const received =

                media.packetsReceived
                - old.media.packetsReceived;

            const lost =

                media.packetsLost
                - old.media.packetsLost;

            if (
                valid(received)
                && valid(lost)
                && received + lost > 0
            ) {

                data.loss =

                    100 * lost / (received + lost);

            }

        }


        // ==================================
        // FRAME DELIVERY MONITOR
        // ==================================

        const frameCount = host

            ? media?.framesEncoded

            : media?.framesDecoded;

        let lastAdvance = now;

        if (
            valid(frameCount)
            && old?.media?.id === media?.id
        ) {

            if (frameCount === old.frameCount) {

                lastAdvance = old.lastAdvance;

                data.frameStatus =

                    now - lastAdvance >= 4000

                        ? "NO NEW FRAMES"

                        : "Waiting for frames";

            } else if (frameCount > old.frameCount) {

                data.frameStatus = host

                    ? "Encoding"

                    : "Decoding";

            }

        }

        if (host && !cameraTrack?.enabled) {

            data.frameStatus = "Camera OFF";

        }


        previous.set(peer.pc, {

            media,

            frameCount,

            lastAdvance,

            feedbackStamp,

            receiverId: receiver?.id
                || old?.receiverId,

            feedbackAt

        });


        return {

            ...data,

            ...calculateRisk(data)

        };

    }


    // ======================================
    // DETERMINE ADAPTATION REQUIREMENT
    // ======================================

    function recommendedFloor(data) {

        if (data.score === null) return 0;

        // Strong network evidence:
        // increase background compression.

        if (
            data.loss !== null
            && (
                data.loss >= 10

                || (
                    data.loss >= 5
                    && data.rtt !== null
                    && data.rtt >= 150
                )
            )
        ) {

            return 2;

        }

        if (
            (data.loss !== null && data.loss >= 3)

            || (data.rtt !== null && data.rtt >= 250)
        ) {

            return 1;

        }

        // Jitter alone does not force lower quality.

        return 0;

    }


    // ======================================
    // PREVENT RAPID PROFILE SWITCHING
    // ======================================

    function updateDecision(next) {

        if (next === appliedFloor) {

            candidateCount = 0;
            candidateFloor = next;

            return;

        }

        if (next === candidateFloor) {

            candidateCount++;

        } else {

            candidateFloor = next;
            candidateCount = 1;

        }

        // Faster escalation, slower relaxation.

        const required =

            next > appliedFloor ? 3 : 5;

        if (candidateCount >= required) {

            appliedFloor = next;
            candidateCount = 0;

        }

    }


    // ======================================
    // CONNECT TO EXISTING ADAPTIVE CONTROLLER
    // ======================================

    window.smartShieldRiskProfile = function(base) {

        if (
            activeSession !== currentSession

            || currentSession?.role !== "host"

            || performance.now() - lastSample > 10000
        ) {

            return base;

        }

        const baseIndex = PROFILES.indexOf(base);

        if (baseIndex < 0) return base;

        // Never override a more conservative
        // bandwidth-based profile.

        return PROFILES[
            Math.max(baseIndex, appliedFloor)
        ];

    };


    // ======================================
    // DISPLAY WARNINGS
    // ======================================

    function showWarnings(warnings) {

        const container = $("riskWarnings");

        container.replaceChildren();

        if (!warnings.length) {

            const row = document.createElement("p");

            row.textContent =
                "No warning thresholds exceeded.";

            row.style.color = "#43dbbd";

            container.appendChild(row);

            return;

        }

        for (const warning of warnings) {

            const row = document.createElement("p");

            row.textContent = "⚠ " + warning;

            row.style.color = "#e9b86a";

            container.appendChild(row);

        }

    }


    // ======================================
    // UPDATE RISK DASHBOARD
    // ======================================

    function display(data, warnings, status) {

        const score = data?.score ?? null;

        const level = classify(score);

        const name = status || level.name;

        $("riskValue").textContent =
            score === null ? "—" : score;

        $("riskValue").style.color = level.color;

        $("riskBar").style.width =
            (score ?? 0) + "%";

        $("riskBar").style.background = level.color;

        $("riskLevel").textContent = name;

        $("riskLevel").style.color = level.color;

        $("riskScore").textContent =
            score === null ? "—" : score + "/100";

        $("riskScore").style.color = level.color;

        $("riskCoverage").textContent = data

            ? data.count + "/4 metrics ("
                + data.coverage + "% weight)"

            : "—";


        const participant =

            currentSession?.participants?.find(

                item => item.id === data?.id

            );


        $("riskPeer").textContent = data

            ? participant?.name || "Peer"

            : "—";


        $("riskFrames").textContent =

            data?.frameStatus || "—";


        $("riskRecommendation").textContent = data

            && data.score !== null

            ? PROFILES[appliedFloor].toUpperCase()

            : "—";


        if (!currentSession || !data) {

            $("riskAction").textContent = "Waiting";

        } else if (currentSession.role !== "host") {

            $("riskAction").textContent =
                "Receiver monitoring";

        } else if ($("adaptiveMode").value !== "auto") {

            $("riskAction").textContent =
                "Manual quality override";

        } else if (data.score === null) {

            $("riskAction").textContent =
                "Awaiting telemetry";

        } else {

            $("riskAction").textContent =

                appliedFloor > 0

                    ? "Risk-based adaptation requested"

                    : "Bandwidth-based adaptation";

        }

        showWarnings(warnings);

    }


    // ======================================
    // SESSION RESET
    // ======================================

    function syncSession() {

        if (activeSession === currentSession) return;

        activeSession = currentSession;

        previous = new WeakMap();

        appliedFloor = 0;
        candidateFloor = 0;
        candidateCount = 0;

        lastSample = -Infinity;

        display(
            null,
            ["Waiting for measurements."],
            "OFFLINE"
        );

    }


    // ======================================
    // MAIN RISK MONITORING LOOP
    // ======================================

    async function monitor() {

        syncSession();

        if (busy) return;

        if (!currentSession) {

            display(
                null,
                ["No active session."],
                "OFFLINE"
            );

            return;

        }

        const session = currentSession;

        const entries = [...peers.entries()];

        const connected = entries.filter(

            ([id, peer]) =>

                peer.pc.connectionState
                === "connected"

        );


        if (!connected.length) {

            appliedFloor = 0;
            candidateCount = 0;
            lastSample = -Infinity;

            display(

                null,

                [entries.length
                    ? "Connection not established."
                    : "Waiting for a participant."],

                entries.length
                    ? "NOT CONNECTED"
                    : "WAITING"

            );

            return;

        }

        busy = true;

        try {

            const results = await Promise.allSettled(

                connected.map(([id, peer]) =>

                    readPeer(id, peer, session.role)

                )

            );

            if (currentSession !== session) return;


            const readings = results

                .filter(result =>
                    result.status === "fulfilled"
                )

                .map(result => result.value)

                .filter(result =>
                    peers.has(result.id)
                );


            const scored = readings.filter(

                item => item.score !== null

            );


            scored.sort((a, b) => b.score - a.score);

            const worst = scored[0]
                || readings[0]
                || null;


            const warnings = [];


            if (connected.length < entries.length) {

                warnings.push(
                    "Some participants are disconnected "
                    + "or still connecting."
                );

            }

            if (
                readings.length < connected.length
                || scored.length < connected.length
            ) {

                warnings.push(
                    "Incomplete participant telemetry."
                );

            }


            let floor = 0;

            for (const data of readings) {

                const person = session.participants?.find(
                    item => item.id === data.id
                );

                const prefix =
                    (person?.name || "Peer") + ": ";


                if (data.coverage < 100) {

                    warnings.push(
                        prefix + "Some metrics unavailable."
                    );

                }

                if (
                    data.bandwidth !== null
                    && data.bandwidth < 1.2
                ) {

                    warnings.push(
                        prefix + "Limited bandwidth."
                    );

                }

                if (
                    data.rtt !== null
                    && data.rtt >= 150
                ) {

                    warnings.push(
                        prefix + "Elevated RTT."
                    );

                }

                if (
                    data.jitter !== null
                    && data.jitter >= 50
                ) {

                    warnings.push(
                        prefix + "Elevated jitter."
                    );

                }

                if (
                    data.loss !== null
                    && data.loss >= 3
                ) {

                    warnings.push(
                        prefix + "Elevated packet loss."
                    );

                }

                if (data.frameStatus === "NO NEW FRAMES") {

                    warnings.push(
                        prefix + "No new video frames. "
                        + "Camera may be off or stalled."
                    );

                }

                floor = Math.max(
                    floor,
                    recommendedFloor(data)
                );

            }


            if (scored.length) {

                updateDecision(floor);

                lastSample = performance.now();

            } else {

                // No reliable risk estimate.
                // Do not generate an artificial score.

                appliedFloor = 0;
                candidateCount = 0;
                lastSample = -Infinity;

            }


            display(worst, warnings);

        } catch (error) {

            console.warn("Risk controller:", error);

            lastSample = -Infinity;

            if (currentSession === session) {

                display(
                    null,
                    ["Network statistics unavailable."],
                    "UNAVAILABLE"
                );

            }

        } finally {

            busy = false;

        }

    }


    // ======================================
    // START CONTROLLER
    // ======================================

    setInterval(monitor, INTERVAL);

    monitor();

})();
