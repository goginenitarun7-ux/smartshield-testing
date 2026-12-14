
// ==========================================
// SMARTCARE SHIELD
// REAL-TIME NETWORK ANALYTICS
// ==========================================

(() => {
    // JET-03A: one sampler per page, even if this script is loaded twice.
    if (window.__smartshieldMetricsJET03A) return;
    window.__smartshieldMetricsJET03A = true;

    const SAMPLE_INTERVAL = 1000;
    const HISTORY_SECONDS = 60;
    const STALL_THRESHOLD = 3000;

    let activeSession = null;
    let selectedPeer = null;
    let previousStats = null;
    let sampling = false;
    let sampledPeer = null;

    let lastPresentedFrame = null;
    let observedStream = null;

    const history = [];


    // ======================================
    // NETWORK PARTICIPANT SELECTOR
    // ======================================

    const networkPanel =
        $("bandwidth").closest(".panel");

    const peerSelect = document.createElement("select");

    Object.assign(peerSelect.style, {

        width: "100%",
        background: "#080f1c",
        color: "#e8eef5",
        border: "1px solid #223249",
        borderRadius: "7px",
        padding: "10px",
        marginBottom: "12px"

    });

    networkPanel.querySelector("h3")
        .after(peerSelect);


    const sourceInfo = document.createElement("p");

    sourceInfo.style.fontSize = "11px";

    sourceInfo.textContent =
        "Waiting for WebRTC connection";

    networkPanel.appendChild(sourceInfo);
    const physicalInfo = document.createElement("pre");
    physicalInfo.style.cssText = "white-space:pre-wrap;font-size:11px;line-height:1.5";
    physicalInfo.hidden = true;
    networkPanel.appendChild(physicalInfo);


    // ======================================
    // CREATE REAL-TIME GRAPH CONTAINERS
    // ======================================

    const chartContainer = $("analyticsChart");
    chartContainer.replaceChildren();
    chartContainer.className = "";

    Object.assign(chartContainer.style, {

        display: "grid",

        gridTemplateColumns:
            "repeat(auto-fit, minmax(240px, 1fr))",

        gap: "15px"

    });


    const chartDefinitions = [

        {
            key: "bandwidth",
            title: "Available Bandwidth",
            unit: "Mbps",
            color: "#43dbbd"
        },

        {
            key: "rtt",
            title: "Round Trip Time",
            unit: "ms",
            color: "#6199e8"
        },

        {
            key: "fps",
            title: "Frame Rate",
            unit: "FPS",
            color: "#43dbbd"
        },

        {
            key: "bitrate",
            title: "Video Bitrate",
            unit: "Mbps",
            color: "#e9b86a"
        },

        {
            key: "jitter",
            title: "Packet Jitter",
            unit: "ms",
            color: "#b18cff"
        },

        {
            key: "loss",
            title: "Packet Loss",
            unit: "%",
            color: "#ff8181"
        }

    ];


    const charts = new Map();


    for (const definition of chartDefinitions) {

        const panel = document.createElement("div");

        Object.assign(panel.style, {

            background: "#080f1c",
            border: "1px solid #223249",
            borderRadius: "8px",
            padding: "15px",
            minWidth: "0"

        });

        const heading = document.createElement("h4");

        heading.textContent = definition.title;
        heading.style.margin = "0 0 10px";

        const value = document.createElement("h2");

        value.textContent = "—";
        value.style.color = definition.color;
        value.style.margin = "0 0 10px";

        const canvas = document.createElement("canvas");

        canvas.width = 500;
        canvas.height = 180;

        canvas.style.width = "100%";
        canvas.style.height = "auto";

        panel.append(heading, value, canvas);

        chartContainer.appendChild(panel);

        charts.set(definition.key, {

            canvas,
            value,
            ...definition

        });

    }


    // ======================================
    // NUMBER UTILITIES
    // ======================================

    function valid(value) {

        return typeof value === "number"
            && Number.isFinite(value);

    }


    function format(value, unit, decimals = 2) {

        return valid(value)

            ? value.toFixed(decimals) + " " + unit

            : "— " + unit;

    }


    function difference(current, previous, field) {

        if (
            !current
            || !previous
            || current.id !== previous.id
            || !valid(current[field])
            || !valid(previous[field])
        ) {

            return null;

        }

        return current[field] - previous[field];

    }


    // ======================================
    // UPDATE PARTICIPANT SELECTOR
    // ======================================

    function updatePeerSelector() {

        const availablePeers = [...peers.keys()];

        const existing = [...peerSelect.options]
            .map(option => option.value);

        const unchanged =

            existing.length === availablePeers.length

            && existing.every(
                (id, i) => id === availablePeers[i]
            );

        if (!unchanged) {

            peerSelect.replaceChildren();

            for (const id of availablePeers) {

                const person =
                    currentSession?.participants.find(
                        person => person.id === id
                    );

                const option =
                    document.createElement("option");

                option.value = id;

                option.textContent =
                    person?.name || "Participant";

                peerSelect.appendChild(option);

            }

        }

        if (!availablePeers.length) {

            peerSelect.replaceChildren();

            const option =
                document.createElement("option");

            option.textContent = "No connected peers";
            option.value = "";

            peerSelect.appendChild(option);

            peerSelect.disabled = true;

            if (selectedPeer !== null) {

                selectedPeer = null;
                resetMeasurements();

            }

            return;

        }

        peerSelect.disabled = false;

        for (const option of peerSelect.options) {

            const person =
                currentSession?.participants.find(
                    person => person.id === option.value
                );

            if (person) {

                option.textContent = person.name;

            }

        }

        if (!availablePeers.includes(selectedPeer)) {

            selectedPeer = availablePeers[0];

            resetMeasurements();

        }

        peerSelect.value = selectedPeer;

    }


    peerSelect.onchange = () => {

        selectedPeer = peerSelect.value;

        resetMeasurements();

    };


    // ======================================
    // READ WEBRTC STATISTICS
    // ======================================

    async function readNetworkStats(peer, role) {

        const report = await peer.pc.getStats();

        const all = [...report.values()];

        const isHost = role === "host";


        // Host measures outgoing main video.
        // Viewer measures incoming main video.

        const videoReports = all.filter(item =>

            item.type === (
                isHost
                    ? "outbound-rtp"
                    : "inbound-rtp"
            )

            && (item.kind || item.mediaType) === "video"

        );


        // This prototype uses one main video stream
        // per direction, without simulcast.

        const media = videoReports.sort((a, b) =>

            (
                b.bytesSent || b.bytesReceived || 0
            )

            - (
                a.bytesSent || a.bytesReceived || 0
            )

        )[0] || null;


        // Find selected ICE transport connection.

        const transport = media?.transportId

            ? report.get(media.transportId)

            : all.find(item =>

                item.type === "transport"

                && item.selectedCandidatePairId

            );


        const pair = transport?.selectedCandidatePairId

            ? report.get(
                transport.selectedCandidatePairId
            )

            : null;


        // The host gets remote receiver feedback
        // through WebRTC RTCP reports.

        const remoteReceiver = isHost && media

            ? (

                report.get(media.remoteId)

                || all.find(item =>

                    item.type === "remote-inbound-rtp"

                    && item.localId === media.id

                )

            )

            : null;


        const result = {

            time: performance.now(),

            bandwidth: null,
            rtt: null,
            jitter: null,
            loss: null,
            fps: null,
            bitrate: null,

            media

        };


        // ==================================
        // AVAILABLE BANDWIDTH
        // ==================================

        const availableBitrate = isHost

            ? pair?.availableOutgoingBitrate

            : pair?.availableIncomingBitrate;

        if (
            valid(availableBitrate)
            && availableBitrate >= 0
        ) {

            result.bandwidth =
                availableBitrate / 1000000;

        }


        // ==================================
        // ROUND TRIP TIME
        // ==================================

        if (
            valid(pair?.currentRoundTripTime)
            && pair.currentRoundTripTime >= 0
        ) {

            result.rtt =
                pair.currentRoundTripTime * 1000;

        }


        // ==================================
        // PACKET JITTER
        // ==================================

        const receiverStats = isHost

            ? remoteReceiver

            : media;

        if (
            valid(receiverStats?.jitter)
            && receiverStats.jitter >= 0
        ) {

            result.jitter =
                receiverStats.jitter * 1000;

        }


        // ==================================
        // FRAME RATE
        // ==================================

        if (
            valid(media?.framesPerSecond)
            && media.framesPerSecond >= 0
        ) {

            result.fps = media.framesPerSecond;

        }


        // ==================================
        // VIDEO BITRATE
        // ==================================

        const previousMedia =
            previousStats?.media;
        result.codec = media ? report.get(media.codecId)?.mimeType ?? null : null;
        result.decoder = media?.decoderImplementation ?? null;
        result.width = media?.frameWidth ?? null;
        result.height = media?.frameHeight ?? null;
        result.powerEfficientDecoder = media?.powerEfficientDecoder ?? null;
        result.playback = !isHost && video.srcObject && video.getVideoPlaybackQuality
            ? {stream: video.srcObject, ...(() => {
                const q = video.getVideoPlaybackQuality();
                return {total: q.totalVideoFrames, dropped: q.droppedVideoFrames};
            })()} : null;
        result.sampleWindowMs = null;
        if (!isHost && media && previousMedia && media.id === previousMedia.id) {
            const ms = media.timestamp - previousMedia.timestamp;
            if (valid(ms) && ms > 0 && ms <= 3500) {
                result.sampleWindowMs = ms;
                const delta = field => {
                    const d = difference(media, previousMedia, field);
                    return valid(d) && d >= 0 ? d : null;
                };
                const decoded = delta("framesDecoded");
                const decodeTime = delta("totalDecodeTime");
                const emitted = delta("jitterBufferEmittedCount");
                const bufferTime = delta("jitterBufferDelay");
                result.intervalDecodedFPS = decoded === null ? null : decoded * 1000 / ms;
                result.decodeMs = decoded > 0 && decodeTime !== null ? 1000 * decodeTime / decoded : null;
                result.jitterBufferMs = emitted > 0 && bufferTime !== null ? 1000 * bufferTime / emitted : null;
                result.droppedFrames = delta("framesDropped");
                result.freezeCount = delta("freezeCount");
                const old = previousStats?.playback, q = result.playback;
                if (old && q && old.stream === q.stream) {
                    const total = q.total - old.total, dropped = q.dropped - old.dropped;
                    if (total > 0 && dropped >= 0 && dropped <= total)
                        result.playbackDropPct = 100 * dropped / total;
                }
            }
        }

        const seconds =

            media && previousMedia

                ? (
                    media.timestamp
                    - previousMedia.timestamp
                ) / 1000

                : null;


        if (
            valid(seconds)
            && seconds > 0
            && media.id === previousMedia.id
            && (currentSession?.source !== "jetson" || seconds <= 3.5)
        ) {

            const byteDifference = difference(

                media,

                previousMedia,

                isHost
                    ? "bytesSent"
                    : "bytesReceived"

            );

            if (
                valid(byteDifference)
                && byteDifference >= 0
            ) {

                result.bitrate =

                    byteDifference * 8

                    / seconds

                    / 1000000;

            }


            // FPS fallback using frame counters.

            if (result.fps === null) {

                const frameDifference = difference(

                    media,

                    previousMedia,

                    isHost
                        ? "framesEncoded"
                        : "framesDecoded"

                );

                if (
                    valid(frameDifference)
                    && frameDifference >= 0
                ) {

                    result.fps =
                        frameDifference / seconds;

                }

            }


            // Viewer packet loss during interval.

            if (!isHost) {

                const received = difference(

                    media,
                    previousMedia,
                    "packetsReceived"

                );

                const lost = difference(

                    media,
                    previousMedia,
                    "packetsLost"

                );

                if (
                    valid(received)
                    && valid(lost)
                    && received >= 0
                    && lost >= 0
                    && received + lost > 0
                ) {

                    result.loss =

                        lost
                        / (received + lost)
                        * 100;

                }

            }

        }


        // Host packet loss from remote RTCP feedback.

        if (
            isHost
            && valid(remoteReceiver?.fractionLost)
            && remoteReceiver.fractionLost >= 0
            && remoteReceiver.fractionLost <= 1
        ) {

            result.loss =
                remoteReceiver.fractionLost * 100;

        }

        return result;

    }


    // ======================================
    // UPDATE METRIC VALUES
    // ======================================

    function displayMetrics(data) {

        $("bandwidth").textContent =
            format(data.bandwidth, "Mbps");

        $("latency").textContent =
            format(data.rtt, "ms");

        $("jitter").textContent =
            format(data.jitter, "ms");

        $("packetLoss").textContent =
            format(data.loss, "%");

        $("fps").textContent =
            format(data.fps, "FPS", 1);

        $("videoBitrate").textContent =
            format(data.bitrate, "Mbps");

        for (const chart of charts.values()) {

            chart.value.textContent = format(

                data[chart.key],

                chart.unit

            );

        }

    }


    // ======================================
    // DRAW REAL-TIME GRAPHS
    // ======================================

    function drawGraph(chart) {

        const canvas = chart.canvas;

        const ctx = canvas.getContext("2d");

        const width = canvas.width;
        const height = canvas.height;

        const left = 52;
        const right = width - 15;

        const top = 15;
        const bottom = height - 30;

        ctx.clearRect(0, 0, width, height);

        ctx.fillStyle = "#080f1c";

        ctx.fillRect(0, 0, width, height);


        const values = history

            .map(point => point[chart.key])

            .filter(valid);


        const maximum = Math.max(

            1,

            ...values

        ) * 1.15;


        // Horizontal grid lines and value labels.

        ctx.font = "11px Arial";

        for (let i = 0; i <= 4; i++) {

            const y =
                bottom - (i / 4) * (bottom - top);

            ctx.strokeStyle = "#223249";

            ctx.beginPath();
            ctx.moveTo(left, y);
            ctx.lineTo(right, y);
            ctx.stroke();

            ctx.fillStyle = "#8da2ba";

            ctx.fillText(

                (maximum * i / 4).toFixed(1),

                5,

                y + 4

            );

        }


        // Vertical time grid.

        for (let i = 0; i <= 4; i++) {

            const x =
                left + (i / 4) * (right - left);

            ctx.strokeStyle = "#223249";

            ctx.beginPath();
            ctx.moveTo(x, top);
            ctx.lineTo(x, bottom);
            ctx.stroke();

        }

        ctx.fillStyle = "#8da2ba";

        ctx.fillText("-60s", left, height - 8);

        ctx.fillText("-30s", width / 2, height - 8);

        ctx.fillText("Now", right - 24, height - 8);


        if (values.length === 0) {

            ctx.fillStyle = "#8da2ba";

            ctx.fillText(

                "Waiting for measurements",

                width / 2 - 65,

                height / 2

            );

            return;

        }


        // Draw measured values, leaving gaps
        // wherever measurements are unavailable.

        const now = performance.now();

        let drawing = false;

        ctx.strokeStyle = chart.color;
        ctx.lineWidth = 2;

        ctx.beginPath();

        for (const point of history) {

            const value = point[chart.key];

            if (!valid(value)) {

                drawing = false;

                continue;

            }

            const x = right -

                (
                    (now - point.time)
                    / (HISTORY_SECONDS * 1000)
                )

                * (right - left);


            if (x < left || x > right) {

                drawing = false;

                continue;

            }


            const y = bottom -

                (value / maximum)
                * (bottom - top);


            if (!drawing) {

                ctx.moveTo(x, y);

                drawing = true;

            } else {

                ctx.lineTo(x, y);

            }

        }

        ctx.stroke();

    }


    function drawAllGraphs() {

        for (const chart of charts.values()) {

            drawGraph(chart);

        }

    }


    // ======================================
    // RESET NETWORK MEASUREMENTS
    // ======================================

    function resetMeasurements() {

        previousStats = null;

        history.length = 0;

        displayMetrics({});

        drawAllGraphs();

    }


    // ======================================
    // FRAME FRESHNESS MONITOR
    // ======================================

    const freshnessHeading =
        $("frameFreshness")
        .closest(".panel")
        .querySelector("small");

    freshnessHeading.textContent =
        "TIME SINCE LAST PRESENTED FRAME";


    function onVideoFrame(now) {

        if (observedStream !== video.srcObject) {

            observedStream = video.srcObject;

            lastPresentedFrame = null;

        }

        if (currentSession && video.srcObject) {

            lastPresentedFrame = now;

        }

        video.requestVideoFrameCallback(onVideoFrame);

    }


    if (
        typeof video.requestVideoFrameCallback
        === "function"
    ) {

        video.requestVideoFrameCallback(onVideoFrame);

    }


    function updateFrameFreshness() {

        const freshness = $("frameFreshness");

        if (observedStream !== video.srcObject) {

            observedStream = video.srcObject;

            lastPresentedFrame = null;

        }

        if (
            !currentSession
            || !video.srcObject
            || document.hidden
            || lastPresentedFrame === null
        ) {

            freshness.textContent = "— ms";

            freshness.style.color = "#8da2ba";

            return;

        }

        const age = Math.max(

            0,

            performance.now() - lastPresentedFrame

        );

        if (age > STALL_THRESHOLD) {

            freshness.textContent =
                (age / 1000).toFixed(1) + " s — STALE";

            freshness.style.color = "#ff8181";

        } else {

            freshness.textContent =
                age.toFixed(0) + " ms";

            freshness.style.color = "#43dbbd";

        }

    }


    // ======================================
    // CONNECTION STATUS
    // ======================================

    function displayConnectionStatus(peer) {

        const label = $("recoveryStatus");

        let status = "Offline";
        let color = "#8da2ba";

        if (currentSession && !peer) {

            status = "Waiting for peer";
            color = "#e9b86a";

        } else if (peer) {

            const state = peer.pc.connectionState;

            if (state === "connected") {

                status = "Connected";
                color = "#43dbbd";

            } else if (
                state === "new"
                || state === "connecting"
            ) {

                status = "Connecting";
                color = "#e9b86a";

            } else {

                status = state.toUpperCase();
                color = "#ff8181";

            }

        }

        label.textContent = status;
        label.style.color = color;

    }


    // ======================================
    // MAIN NETWORK SAMPLING LOOP
    // ======================================

    // JET-03A: feedback protocol 1, single-flight and no replay of old samples.
    let feedbackPending = false;
    let feedbackNextAt = -Infinity;
    let feedbackFailures = 0;
    let feedbackStatus = "Waiting for fresh sample";
    let feedbackTerminalSession = null;
    let feedbackLastAccepted = null;
    let feedbackSession = null;

    function retryAfterMs(value, now = Date.now()) {
        if (typeof value !== "string" || !value.trim()) return null;
        const raw = value.trim();
        if (/^\d+$/.test(raw)) {
            const ms = Number(raw) * 1000;
            return Number.isFinite(ms) ? ms : null;
        }
        const date = Date.parse(raw);
        return Number.isFinite(date) ? Math.max(0, date - now) : null;
    }

    function publishPhysicalFeedback(session, peerId, peer, data) {
        if (session.source !== "jetson" || session.role !== "viewer"
            || currentSession !== session || peers.get(peerId) !== peer
            || peer.pc.connectionState !== "connected" || !data.media
            || !session.participants.some(p => p.id === peerId && p.role === "host")) return;
        // Keep the single-flight lock across session transitions. Reset display state only.
        if (feedbackSession !== session) {
            feedbackSession = session;
            feedbackLastAccepted = null;
            feedbackFailures = 0;
            feedbackStatus = "Waiting for fresh sample";
        }
        const now = performance.now();
        if (feedbackPending || now < feedbackNextAt || feedbackTerminalSession === session) return;
        if (!valid(data.sampleWindowMs) || data.sampleWindowMs <= 0 || data.sampleWindowMs > 3500
            || now - data.time > 1500) return;
        const number = (v, factor = 1) => valid(v) && v >= 0 && Number.isFinite(v * factor) ? v * factor : null;
        const body = {
            protocol_version: 1, peer_id: peerId,
            rtt_ms: number(data.rtt), jitter_ms: number(data.jitter),
            packet_loss_pct: number(data.loss), received_bitrate_bps: number(data.bitrate, 1000000),
            available_incoming_bitrate_bps: number(data.bandwidth, 1000000),
            decoded_fps: number(data.intervalDecodedFPS ?? data.fps), sample_window_ms: data.sampleWindowMs
        };
        feedbackPending = true;
        feedbackNextAt = now + SAMPLE_INTERVAL;
        feedbackStatus = "Sending fresh sample";
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2500);
        const stillCurrent = () => currentSession === session && peers.get(peerId) === peer;
        // No retries of this body: the next sampling cycle supplies fresh measurements.
        (async () => {
            try {
                const response = await fetch('/api/sessions/' + encodeURIComponent(session.session_id) + '/network-feedback', {
                    method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + session.token},
                    body: JSON.stringify(body), cache: 'no-store', signal: controller.signal
                });
                if (response.status === 429) {
                    feedbackFailures++;
                    const retry = retryAfterMs(response.headers.get("Retry-After"));
                    const fallback = Math.min(15000, 1000 * 2 ** Math.min(feedbackFailures - 1, 4));
                    feedbackNextAt = Math.max(feedbackNextAt, performance.now() + Math.max(1000, retry ?? fallback));
                    if (stillCurrent()) feedbackStatus = "Rate limited; waiting for fresh sample";
                    return;
                }
                if (response.status === 401 || response.status === 403 || response.status === 404 || response.status === 422) {
                    feedbackTerminalSession = session;
                    if (stillCurrent()) feedbackStatus = "Feedback stopped: HTTP " + response.status;
                    return;
                }
                if (!response.ok) throw new Error("HTTP " + response.status);
                const ack = await response.json();
                if (ack.accepted !== true || !Number.isSafeInteger(ack.sequence)) throw new Error("Invalid feedback acknowledgement");
                feedbackFailures = 0;
                if (stillCurrent()) {
                    feedbackLastAccepted = performance.now();
                    feedbackStatus = "Accepted sequence " + ack.sequence;
                }
            } catch (error) {
                feedbackFailures++;
                feedbackNextAt = Math.max(feedbackNextAt, performance.now() + Math.min(15000, 1000 * 2 ** Math.min(feedbackFailures - 1, 4)));
                if (stillCurrent()) feedbackStatus = "Feedback unavailable: " + error.message;
            } finally {
                clearTimeout(timer);
                feedbackPending = false;
            }
        })();
    }

    function displayPhysicalDiagnostics(data) {
        physicalInfo.hidden = currentSession?.source !== "jetson" || currentSession?.role !== "viewer";
        if (physicalInfo.hidden) return;
        const age = feedbackSession === currentSession && feedbackLastAccepted !== null
            ? Math.max(0, performance.now() - feedbackLastAccepted) : null;
        const status = feedbackSession === currentSession ? feedbackStatus : "Waiting for fresh sample";
        physicalInfo.textContent = [
            "Jetson receiver diagnostics (interval values)",
            "Codec: " + (data.codec ?? "—"),
            "Resolution: " + (data.width && data.height ? data.width + " × " + data.height : "—"),
            "Decoder: " + (data.decoder ?? "Unavailable"),
            "Power efficient decoder (reported): " + (data.powerEfficientDecoder ?? "Unavailable"),
            "Decoded: " + format(data.intervalDecodedFPS, "FPS", 1),
            "Decode time/frame: " + format(data.decodeMs, "ms"),
            "Jitter buffer/frame: " + format(data.jitterBufferMs, "ms"),
            "Inbound RTP dropped frames: " + format(data.droppedFrames, "frames", 0),
            "Playback dropped: " + format(data.playbackDropPct, "%"),
            "New freezes: " + format(data.freezeCount, "", 0),
            "Feedback: " + status,
            "Last local ACK age: " + (age === null ? "—" : Math.round(age) + " ms" + (age >= 3500 ? " (potentially stale)" : ""))
        ].join("\n");
    }

    async function sampleNetwork() {

        if (sampling) return;

        if (activeSession !== currentSession) {

            activeSession = currentSession;

            selectedPeer = null;
            lastPresentedFrame = null;

            resetMeasurements();

        }

        updatePeerSelector();

        const peer = peers.get(selectedPeer);

        displayConnectionStatus(peer);

        if (sampledPeer !== peer) {
            sampledPeer = peer;
            resetMeasurements();
        }

        if (!currentSession || !peer) {

            displayMetrics({});
            displayPhysicalDiagnostics({});

            sourceInfo.textContent =
                "Waiting for WebRTC connection";

            return;

        }


        const session = currentSession;

        const peerId = selectedPeer;


        if (peer.pc.connectionState !== "connected") {

            previousStats = null;

            displayMetrics({});
            displayPhysicalDiagnostics({});

            history.push({
                time: performance.now()
            });

            drawAllGraphs();

            sourceInfo.textContent =
                "Connection not established";

            trimHistory();

            return;

        }

        sampling = true;

        try {

            const data = await readNetworkStats(

                peer,

                session.role

            );

            if (
                currentSession !== session
                || selectedPeer !== peerId
                || peers.get(peerId) !== peer
            ) return;


            publishPhysicalFeedback(session, peerId, peer, data);

            previousStats = data;

            history.push(data);

            trimHistory();

            displayMetrics(data);
            displayPhysicalDiagnostics(data);

            drawAllGraphs();


            sourceInfo.textContent =

                session.role === "host"

                    ? "Outgoing host video | Remote RTCP feedback"

                    : "Incoming host video | Local receiver stats";


            if (data.bandwidth === null) {

                sourceInfo.textContent +=

                    " | Bandwidth estimate unavailable";

            }

        } catch (error) {

            if (
                currentSession === session
                && selectedPeer === peerId
            ) {

                previousStats = null;

                displayMetrics({});
                displayPhysicalDiagnostics({});

                history.push({
                    time: performance.now()
                });

                trimHistory();

                drawAllGraphs();

                sourceInfo.textContent =
                    "Network statistics unavailable";

            }

            console.warn("WebRTC statistics:", error);

        } finally {

            sampling = false;

        }

    }


    // ======================================
    // KEEP ONLY LAST 60 SECONDS
    // ======================================

    function trimHistory() {

        const cutoff =

            performance.now()
            - HISTORY_SECONDS * 1000;

        while (

            history.length

            && history[0].time < cutoff

        ) {

            history.shift();

        }

    }


    // ======================================
    // START MONITORING SERVICES
    // ======================================

    // Self-scheduling loop: do not queue additional getStats calls.
    async function runSamplingLoop() {
        const started = performance.now();
        try { await sampleNetwork(); }
        catch (error) { console.warn("Network sampler:", error); }
        finally {
            setTimeout(runSamplingLoop, Math.max(0, SAMPLE_INTERVAL - (performance.now() - started)));
        }
    }
    setInterval(updateFrameFreshness, 250);
    runSamplingLoop();

    drawAllGraphs();

})();
