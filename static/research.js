
// ==========================================
// SMARTCARE SHIELD
// RESEARCH ANALYTICS + CSV EXPORT
// ==========================================

(() => {

    const INTERVAL = 2000;
    const MAX_ROWS = 20000;

    let recording = false;
    let busy = false;

    let run = null;
    let measurements = [];
    let recoveryEvents = [];

    let previousStats = new WeakMap();

    let peerAliases = new Map();

    let status = "Ready to record";


    // ======================================
    // RESEARCH DASHBOARD
    // ======================================

    const panel = document.createElement("section");

    panel.className = "panel";
    panel.style.marginTop = "20px";

    panel.innerHTML = `
        <h3>Research Analytics</h3>

        <p>
            LIVE TELEMETRY — NONCLINICAL PROTOTYPE
        </p>

        <div style="
            background:#080f1c;
            border:1px solid #223249;
            padding:20px;
            border-radius:10px;
            text-align:center;
        ">

            <h2 id="researchStatus">
                READY
            </h2>

            <p id="researchMessage">
                Start a session to record.
            </p>

        </div>

        <label>Experiment Label</label>

        <input
            id="experimentLabel"
            placeholder="Example: Critical ROI Test 01"
            maxlength="80"
            style="
                width:100%;
                box-sizing:border-box;
                background:#080f1c;
                color:white;
                padding:12px;
                border:1px solid #223249;
                border-radius:6px;
                margin:10px 0;
            "
        >

        <div class="metric">
            <span>Sampling Interval</span>
            <strong>2 seconds</strong>
        </div>

        <div class="metric">
            <span>Recording Duration</span>
            <strong id="researchDuration">00:00</strong>
        </div>

        <div class="metric">
            <span>Measurement Rows</span>
            <strong id="researchCount">0</strong>
        </div>

        <div class="metric">
            <span>Recovery Events</span>
            <strong id="researchEventCount">0</strong>
        </div>

        <div class="metric">
            <span>Telemetry Source</span>
            <strong>WebRTC + Local Modules</strong>
        </div>

        <div style="
            display:flex;
            flex-wrap:wrap;
            gap:8px;
            margin:15px 0;
        ">

            <button id="researchStart">
                Start Recording
            </button>

            <button id="researchStop">
                Stop Recording
            </button>

            <button id="researchClear">
                Clear Data
            </button>

        </div>

        <div style="
            display:flex;
            flex-wrap:wrap;
            gap:8px;
            margin:15px 0;
        ">

            <button id="exportMeasurements">
                Export Measurements CSV
            </button>

            <button id="exportRecovery">
                Export Recovery Events CSV
            </button>

        </div>

        <h4>Latest Recorded Measurements</h4>

        <div id="researchPreview">
            No measurements recorded.
        </div>

        <p style="
            font-size:12px;
            color:#8da2ba;
        ">
            Export before refreshing the page.
            No video, audio, keys or invitation
            codes are recorded.
        </p>
    `;

    $("rescueState")
        .closest(".panel")
        .after(panel);


    // ======================================
    // UTILITY FUNCTIONS
    // ======================================

    function valid(value) {

        return Number.isFinite(value)
            && value >= 0;

    }

    function numberOrNull(value) {

        return valid(value) ? value : null;

    }

    function rounded(value, digits = 3) {

        return valid(value)

            ? Number(value.toFixed(digits))

            : null;

    }

    function textValue(id) {

        const value =
            $(id)?.textContent?.trim();

        if (
            !value
            || value === "—"
            || value === "-"
        ) return null;

        return value;

    }

    function numericValue(id) {

        const value = textValue(id);

        if (!value) return null;

        const cleaned = value.replace(
            /[,\u00a0\u202f]/g,
            ""
        );

        const match = cleaned.match(
            /\d+(?:\.\d+)?/
        );

        return match
            ? Number(match[0])
            : null;

    }

    function durationMs(id) {

        const value = textValue(id);

        if (!value) return null;

        const number = numericValue(id);

        if (number === null) return null;

        return /\bms\b/i.test(value)

            ? number

            : /\bs\b/i.test(value)

                ? number * 1000

                : null;

    }

    function formatDuration(seconds) {

        const s = Math.floor(seconds);

        const minutes = Math.floor(s / 60);

        const remainder = s % 60;

        return String(minutes).padStart(2, "0")
            + ":"
            + String(remainder).padStart(2, "0");

    }

    function peerAlias(id) {

        if (!peerAliases.has(id)) {

            peerAliases.set(
                id,
                "peer_" + (peerAliases.size + 1)
            );

        }

        return peerAliases.get(id);

    }


    // ======================================
    // EXPERIMENT TIMESTAMP
    // ======================================

    function baseRecord(experiment) {

        return {

            experiment_id: experiment.id,

            experiment_label: experiment.label,

            timestamp_utc: new Date().toISOString(),

            elapsed_seconds: rounded(
                (
                    performance.now()
                    - experiment.startedAt
                ) / 1000
            ),

            role: experiment.role,

            tab_visibility:

                document.hidden
                    ? "background"
                    : "foreground"

        };

    }


    // ======================================
    // EXACT COMBINED ROI AREA
    //
    // Sweep through rectangle coordinates.
    // Overlapping areas are counted once.
    // ======================================

    function unionArea(regions) {

        const rectangles = regions.filter(r =>

            r

            && valid(r.x)
            && valid(r.y)
            && valid(r.width)
            && valid(r.height)

            && r.width > 0
            && r.height > 0

            && r.x + r.width <= 1.000001
            && r.y + r.height <= 1.000001

        );

        if (!rectangles.length) return 0;

        const xs = [...new Set(

            rectangles.flatMap(r => [

                r.x,

                Math.min(1, r.x + r.width)

            ])

        )].sort((a, b) => a - b);

        let area = 0;

        for (let i = 0; i < xs.length - 1; i++) {

            const left = xs[i];
            const right = xs[i + 1];

            const middle = (left + right) / 2;

            const intervals = rectangles

                .filter(r =>

                    middle >= r.x

                    && middle < r.x + r.width

                )

                .map(r => [

                    r.y,

                    Math.min(1, r.y + r.height)

                ])

                .sort((a, b) => a[0] - b[0]);

            if (!intervals.length) continue;

            let start = intervals[0][0];
            let end = intervals[0][1];

            let totalHeight = 0;

            for (
                let j = 1;
                j < intervals.length;
                j++
            ) {

                const [low, high] = intervals[j];

                if (low <= end) {

                    end = Math.max(end, high);

                } else {

                    totalHeight += end - start;

                    start = low;
                    end = high;

                }

            }

            totalHeight += end - start;

            area += (right - left) * totalHeight;

        }

        return Math.max(0, Math.min(1, area));

    }


    // ======================================
    // READ ACTUAL SHARED ROI STATE
    // ======================================

    async function readROI(session) {

        try {

            const data = await sessionAPI(

                "/api/sessions/"

                + session.session_id

                + "/roi"

            );

            const manual =
                data.manual_regions || [];

            const automatic = data.auto_enabled

                ? data.auto_regions || []

                : [];

            const manualRegions =
                manual.map(item => item.region);

            const automaticRegions =
                automatic.map(item => item.region);

            const objectConfidences = automatic

                .filter(item =>
                    item.confidence_kind
                    !== "landmark_visibility"
                )

                .map(item => item.confidence)

                .filter(valid);

            const bodyVisibility = automatic

                .filter(item =>
                    item.confidence_kind
                    === "landmark_visibility"
                )

                .map(item => item.confidence)

                .filter(valid);

            function averagePercent(values) {

                return values.length

                    ? values.reduce(
                        (sum, v) => sum + v,
                        0
                    ) / values.length * 100

                    : null;

            }

            const confidence =
                averagePercent(objectConfidences);

            const landmarkVisibility =
                averagePercent(bodyVisibility);

            const combined = unionArea([

                ...manualRegions,

                ...automaticRegions

            ]);

            return {

                roi_data_available: true,

                auto_roi_enabled: data.auto_enabled,

                ai_detection_mode:
                    data.detector_mode ?? null,

                manual_roi_count: manual.length,

                auto_roi_count: automatic.length,

                manual_roi_area_pct: rounded(

                    unionArea(manualRegions) * 100

                ),

                auto_roi_area_pct: rounded(

                    unionArea(automaticRegions) * 100

                ),

                combined_roi_area_pct: rounded(
                    combined * 100
                ),

                background_area_pct: rounded(

                    (1 - combined) * 100

                ),

                ai_confidence_avg_pct:
                    rounded(confidence),

                ai_landmark_visibility_avg_pct:
                    rounded(landmarkVisibility),

                ai_inference_ms:

                    rounded(data.inference_ms)

            };

        } catch (error) {

            console.warn("Research ROI:", error);

            return {

                roi_data_available: false,

                auto_roi_enabled: null,

                ai_detection_mode: null,

                manual_roi_count: null,

                auto_roi_count: null,

                manual_roi_area_pct: null,

                auto_roi_area_pct: null,

                combined_roi_area_pct: null,

                background_area_pct: null,

                ai_confidence_avg_pct: null,

                ai_landmark_visibility_avg_pct: null,

                ai_inference_ms: null

            };

        }

    }


    // ======================================
    // READ DIRECT WEBRTC STATISTICS
    // ======================================

    async function readNetwork(peer, role) {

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

                report.get(item.codecId)
                    ?.mimeType || ""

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

        const pair = transport

            ? report.get(

                transport.selectedCandidatePairId

            )

            : null;


        const remote = host && media

            ? (

                report.get(media.remoteId)

                || all.find(item =>

                    item.type === "remote-inbound-rtp"

                    && item.localId === media.id

                )

            )

            : null;


        const receiver = host ? remote : media;

        const estimate = host

            ? pair?.availableOutgoingBitrate

            : pair?.availableIncomingBitrate;


        const bytes = host

            ? media?.bytesSent

            : media?.bytesReceived;

        const frames = host

            ? media?.framesEncoded

            : media?.framesDecoded;

        const old = previousStats.get(peer.pc);


        let bitrate = null;

        let fps = numberOrNull(
            media?.framesPerSecond
        );

        let loss = null;

        let sampleSeconds = null;


        // ==================================
        // CALCULATE INTERVAL MEASUREMENTS
        // ==================================

        if (
            media

            && old

            && old.id === media.id

            && media.timestamp > old.timestamp
        ) {

            sampleSeconds =

                (media.timestamp - old.timestamp)
                / 1000;


            if (

                valid(bytes)

                && valid(old.bytes)

                && bytes >= old.bytes

            ) {

                bitrate =

                    (bytes - old.bytes) * 8

                    / sampleSeconds

                    / 1000000;

            }


            if (

                fps === null

                && valid(frames)

                && valid(old.frames)

                && frames >= old.frames

            ) {

                fps =

                    (frames - old.frames)
                    / sampleSeconds;

            }


            if (!host) {

                const received =

                    media.packetsReceived
                    - old.packetsReceived;

                const lost =

                    media.packetsLost
                    - old.packetsLost;

                if (

                    valid(received)

                    && valid(lost)

                    && received + lost > 0

                ) {

                    loss =

                        100 * lost
                        / (received + lost);

                }

            }

        }


        // Sender receives remote loss feedback.

        if (

            host

            && valid(remote?.fractionLost)

            && remote.fractionLost <= 1

        ) {

            loss = remote.fractionLost * 100;

        }


        if (media) {

            previousStats.set(peer.pc, {

                id: media.id,

                timestamp: media.timestamp,

                bytes,

                frames,

                packetsReceived:
                    media.packetsReceived,

                packetsLost:
                    media.packetsLost

            });

        }


        return {

            network_data_available:
                Boolean(media || pair),

            connection_state:
                peer.pc.connectionState,

            ice_state:
                peer.pc.iceConnectionState,

            media_direction:

                host ? "outbound" : "inbound",

            network_interval_seconds:

                rounded(sampleSeconds),

            bandwidth_estimate_mbps:

                valid(estimate)

                    ? rounded(estimate / 1000000)

                    : null,

            rtt_ms:

                valid(pair?.currentRoundTripTime)

                    ? rounded(

                        pair.currentRoundTripTime
                        * 1000

                    )

                    : null,

            jitter_ms:

                valid(receiver?.jitter)

                    ? rounded(receiver.jitter * 1000)

                    : null,

            packet_loss_pct: rounded(loss),

            packet_loss_source:

                host

                    ? "remote_rtcp_feedback"

                    : "local_interval_delta",

            video_fps: rounded(fps),

            video_rtp_payload_mbps:
                rounded(bitrate),

            video_payload_bytes_total:
                numberOrNull(bytes),

            video_frames_total:
                numberOrNull(frames),

            frame_width:
                numberOrNull(media?.frameWidth),

            frame_height:
                numberOrNull(media?.frameHeight),

            frames_dropped_total:

                host

                    ? null

                    : numberOrNull(
                        media?.framesDropped
                    ),

            codec:

                report.get(media?.codecId)
                    ?.mimeType || null

        };

    }


    // ======================================
    // SNAPSHOT EXISTING MODULE TELEMETRY
    //
    // These values describe the local
    // dashboard, not individual peers.
    // ======================================

    function readModules(role) {

        const host = role === "host";

        return {

            module_telemetry_source:
                "local_dashboard_snapshot",

            encrypt_average_ms:

                durationMs("encryptTime"),

            decrypt_average_ms:

                durationMs("decryptTime"),

            encrypted_video_frames_total:

                numericValue("encryptedVideo"),

            decrypted_video_frames_total:

                numericValue("decryptedVideo"),

            encrypted_audio_frames_total:

                numericValue("encryptedAudio"),

            decrypted_audio_frames_total:

                numericValue("decryptedAudio"),

            crypto_failures_total:

                numericValue("cryptoFailures"),


            adaptive_control_mode:

                host

                    ? $("adaptiveMode")?.value || null

                    : null,

            adaptive_profile:

                host

                    ? textValue("adaptiveProfile")

                    : null,

            background_linear_resolution_pct:

                host

                    ? numericValue("backgroundQuality")

                    : null,

            requested_video_cap_mbps:

                host

                    ? numericValue("targetBitrate")

                    : null,

            processing_average_ms:

                host

                    ? durationMs("processingTime")

                    : null,

            processing_fps:

                host

                    ? numericValue("processingFPS")

                    : null,


            dashboard_risk_score:

                numericValue("riskValue"),

            dashboard_risk_level:

                textValue("riskLevel"),

            dashboard_risk_coverage:

                textValue("riskCoverage"),

            controller_action:

                textValue("riskAction"),

            rescue_state:

                textValue("rescueState"),

            frame_presentation_age_ms:

                document.hidden

                    ? null

                    : durationMs("rescueFrameAge"),

            frame_age_source:

                host

                    ? "local_camera_presentation"

                    : "receiver_presentation",

            current_recovery_attempts:

                numericValue("rescueAttempts"),

            signaling_state:

                textValue("rescueSignaling")

        };

    }


    // ======================================
    // ALL MEASUREMENT COLUMNS
    // ======================================

    const BASE_COLUMNS = [

        "experiment_id",
        "experiment_label",
        "timestamp_utc",
        "elapsed_seconds",
        "role",
        "tab_visibility"

    ];

    const MEASUREMENT_COLUMNS = [

        ...BASE_COLUMNS,

        "sample_index",
        "peer_alias",

        "network_data_available",
        "connection_state",
        "ice_state",
        "media_direction",
        "network_interval_seconds",
        "bandwidth_estimate_mbps",
        "rtt_ms",
        "jitter_ms",
        "packet_loss_pct",
        "packet_loss_source",
        "video_fps",
        "video_rtp_payload_mbps",
        "video_payload_bytes_total",
        "video_frames_total",
        "frame_width",
        "frame_height",
        "frames_dropped_total",
        "codec",

        "roi_data_available",
        "auto_roi_enabled",
        "manual_roi_count",
        "auto_roi_count",
        "manual_roi_area_pct",
        "auto_roi_area_pct",
        "combined_roi_area_pct",
        "background_area_pct",
        "ai_confidence_avg_pct",

        "ai_landmark_visibility_avg_pct",

        "ai_detection_mode",
        "ai_inference_ms",

        "module_telemetry_source",
        "encrypt_average_ms",
        "decrypt_average_ms",
        "encrypted_video_frames_total",
        "decrypted_video_frames_total",
        "encrypted_audio_frames_total",
        "decrypted_audio_frames_total",
        "crypto_failures_total",

        "adaptive_control_mode",
        "adaptive_profile",
        "background_linear_resolution_pct",
        "requested_video_cap_mbps",
        "processing_average_ms",
        "processing_fps",

        "dashboard_risk_score",
        "dashboard_risk_level",
        "dashboard_risk_coverage",
        "controller_action",
        "rescue_state",
        "frame_presentation_age_ms",
        "frame_age_source",
        "current_recovery_attempts",
        "signaling_state"

    ];

    const EVENT_COLUMNS = [

        ...BASE_COLUMNS,

        "event_type",
        "recovery_trigger",
        "attempt_number"

    ];


    // ======================================
    // RECORD RESCUE EVENTS
    // ======================================

    function addEvent(
        type,
        trigger = null,
        attempt = null
    ) {

        if (!run) return;

        if (recoveryEvents.length >= MAX_ROWS) {

            return;

        }

        recoveryEvents.push({

            ...baseRecord(run),

            event_type: type,

            recovery_trigger: trigger,

            attempt_number: attempt

        });

    }


    document.addEventListener(

        "smartshield:rescue-event",

        event => {

            if (

                !recording

                || !run

                || currentSession !== run.session

            ) return;


            const message = String(

                event.detail?.message || ""

            );


            const restart = message.match(

                /(MANUAL|AUTOMATIC) ICE restart attempt (\d+)\/\d+/

            );


            if (restart) {

                addEvent(

                    "ICE_RESTART_ATTEMPT",

                    restart[1],

                    Number(restart[2])

                );

            } else if (

                message.endsWith(
                    "Media connection recovered."
                )

            ) {

                addEvent("ICE_RECOVERY_REPORTED");

            } else if (

                message.endsWith(
                    "Recovery answer accepted."
                )

            ) {

                addEvent("RECOVERY_ANSWER_ACCEPTED");

            } else if (

                message.endsWith(
                    "Recovery answer sent."
                )

            ) {

                addEvent("RECOVERY_ANSWER_SENT");

            } else if (

                message.endsWith(
                    "Host requested connection recovery."
                )

            ) {

                addEvent("RECOVERY_OFFER_RECEIVED");

            } else if (

                message.endsWith(
                    "Recovery attempt timed out."
                )

            ) {

                addEvent("RECOVERY_TIMEOUT");

            } else if (

                message.endsWith(
                    "Automatic recovery limit reached."
                )

            ) {

                addEvent("RECOVERY_LIMIT_REACHED");

            } else if (

                message.startsWith(
                    "Receiver video: "
                )

            ) {

                const state = message

                    .replace("Receiver video: ", "")

                    .replaceAll(" ", "_");

                const allowed = [

                    "LIVE",
                    "DELAYED",
                    "STALE_VIDEO",
                    "WAITING_FOR_VIDEO",
                    "DISCONNECTED"

                ];

                if (allowed.includes(state)) {

                    addEvent("VIDEO_" + state);

                }

            } else if (

                /Recovery error|Recovery answer error|Recovery answer failed/i
                    .test(message)

            ) {

                addEvent("RECOVERY_ERROR");

            }


            // Do not store raw participant names
            // or complete rescue messages.

            updatePanel();

        }

    );


    // ======================================
    // RECORD ONE RESEARCH SAMPLE
    // ======================================

    async function recordSample() {

        if (!recording || busy || !run) return;


        if (currentSession !== run.session) {

            stopRecording("Session ended");

            return;

        }


        const experiment = run;

        const session = experiment.session;

        busy = true;

        try {

            const entries = [...peers.entries()];

            const [roi, network] = await Promise.all([

                readROI(session),

                Promise.all(

                    entries.map(async ([id, peer]) => {

                        try {

                            return {

                                peer_alias: peerAlias(id),

                                ...await readNetwork(

                                    peer,

                                    experiment.role

                                )

                            };

                        } catch {

                            return {

                                peer_alias: peerAlias(id),

                                network_data_available:
                                    false,

                                connection_state:
                                    peer.pc.connectionState

                            };

                        }

                    })

                )

            ]);


            if (

                !recording

                || run !== experiment

                || currentSession !== session

            ) return;


            experiment.sampleIndex++;

            const common = {

                ...baseRecord(experiment),

                sample_index:

                    experiment.sampleIndex,

                ...roi,

                ...readModules(experiment.role)

            };


            // One row per participant connection.
            // Record an unavailable row if no peers.

            const rows = network.length

                ? network

                : [{

                    peer_alias: null,

                    network_data_available: false,

                    connection_state: "no_peer"

                }];


            for (const row of rows) {

                if (measurements.length >= MAX_ROWS) {

                    stopRecording("Storage limit reached");

                    break;

                }

                measurements.push({

                    ...common,

                    ...row

                });

            }


            updatePreview();

        } catch (error) {

            console.warn("Research recording:", error);

            status = "Sample collection error";

        } finally {

            busy = false;

            updatePanel();

        }

    }


    // ======================================
    // START RECORDING
    // ======================================

    function startRecording() {

        if (!currentSession || recording || busy) {

            return;

        }


        if (

            measurements.length

            || recoveryEvents.length

        ) {

            const confirmed = confirm(

                "Starting another experiment will "

                + "replace previous measurements. "

                + "Continue?"

            );

            if (!confirmed) return;

        }


        measurements = [];

        recoveryEvents = [];

        previousStats = new WeakMap();

        peerAliases = new Map();


        run = {

            id: crypto.randomUUID(),

            label:

                $("experimentLabel").value.trim()

                || "SmartCare Shield experiment",

            role: currentSession.role,

            session: currentSession,

            startedAt: performance.now(),

            stoppedAt: null,

            sampleIndex: 0

        };


        recording = true;

        window.smartShieldHistoryAttach?.(
            run,
            measurements,
            recoveryEvents
        );

        status = "Collecting live measurements";

        addEvent("RECORDING_STARTED");

        updatePanel();

        recordSample();

    }


    // ======================================
    // STOP RECORDING
    // ======================================

    function stopRecording(
        reason = "Stopped by user"
    ) {

        if (!recording || !run) return;

        run.stoppedAt = performance.now();

        addEvent("RECORDING_STOPPED");

        recording = false;

        window.smartShieldHistoryFinish?.(run.id);

        status = reason;

        updatePanel();

    }


    // ======================================
    // CSV ENCODING
    //
    // Missing values remain empty.
    // Protect text from spreadsheet formulas.
    // ======================================

    function csvCell(value) {

        if (
            value === null
            || value === undefined
        ) return '""';

        let text = String(value);

        if (

            typeof value === "string"

            && /^[\s]*[=+\-@]/.test(text)

        ) {

            text = "'" + text;

        }

        return '"'

            + text.replaceAll('"', '""')

            + '"';

    }


    function exportCSV(rows, columns, suffix) {

        if (!rows.length || !run) return;

        const lines = [

            columns.map(csvCell).join(","),

            ...rows.map(row =>

                columns.map(

                    column => csvCell(row[column])

                ).join(",")

            )

        ];


        const blob = new Blob(

            ["\uFEFF", lines.join("\r\n")],

            {

                type: "text/csv;charset=utf-8;"

            }

        );

        const url = URL.createObjectURL(blob);

        const anchor = document.createElement("a");

        const timestamp = new Date()

            .toISOString()

            .replace(/[:.]/g, "-");


        anchor.href = url;

        anchor.download =

            "SmartCareShield_"

            + run.role + "_"

            + suffix + "_"

            + timestamp + ".csv";


        document.body.appendChild(anchor);

        anchor.click();

        anchor.remove();

        setTimeout(

            () => URL.revokeObjectURL(url),

            1000

        );

    }


    // ======================================
    // DISPLAY LATEST MEASUREMENT
    // ======================================

    function updatePreview() {

        const target = $("researchPreview");

        target.replaceChildren();

        const latest = measurements.at(-1);

        if (!latest) {

            target.textContent =
                "No measurements recorded.";

            return;

        }


        const fields = [

            ["Participant", "peer_alias", ""],

            ["Bandwidth", "bandwidth_estimate_mbps", " Mbps"],

            ["RTT", "rtt_ms", " ms"],

            ["Jitter", "jitter_ms", " ms"],

            ["Packet Loss", "packet_loss_pct", "%"],

            ["Video FPS", "video_fps", " FPS"],

            ["Video Bitrate", "video_rtp_payload_mbps", " Mbps"],

            ["Combined ROI Area", "combined_roi_area_pct", "%"],

            ["Quality Profile", "adaptive_profile", ""],

            ["Network Risk", "dashboard_risk_score", "/100"]

        ];


        for (const [label, key, unit] of fields) {

            const row = document.createElement("div");

            row.className = "metric";

            const name = document.createElement("span");

            name.textContent = label;

            const value = document.createElement("strong");

            value.textContent =

                latest[key] === null

                || latest[key] === undefined

                    ? "—"

                    : latest[key] + unit;

            row.append(name, value);

            target.appendChild(row);

        }

    }


    // ======================================
    // UPDATE RECORDING DASHBOARD
    // ======================================

    function updatePanel() {

        const elapsed = run

            ? (

                (run.stoppedAt ?? performance.now())

                - run.startedAt

            ) / 1000

            : 0;


        $("researchStatus").textContent =

            recording

                ? "● RECORDING"

                : run

                    ? "STOPPED"

                    : "READY";


        $("researchStatus").style.color =

            recording

                ? "#ff8181"

                : "#43dbbd";


        $("researchMessage").textContent = status;

        $("researchDuration").textContent =

            formatDuration(elapsed);

        $("researchCount").textContent =

            measurements.length;

        $("researchEventCount").textContent =

            recoveryEvents.length;


        $("researchStart").disabled =

            !currentSession || recording || busy;

        $("researchStop").disabled = !recording;

        $("researchClear").disabled =

            recording || busy;

        $("experimentLabel").disabled = recording;


        $("exportMeasurements").disabled =

            !measurements.length;

        $("exportRecovery").disabled =

            !recoveryEvents.length;

    }


    // ======================================
    // BUTTON EVENTS
    // ======================================

    $("researchStart").onclick = startRecording;

    $("researchStop").onclick = () => {

        stopRecording();

    };


    $("researchClear").onclick = () => {

        if (recording || busy) return;

        if (!confirm("Clear all recorded data?")) {

            return;

        }

        measurements = [];

        recoveryEvents = [];

        run = null;

        status = "Ready to record";

        updatePreview();

        updatePanel();

    };


    $("exportMeasurements").onclick = () => {

        exportCSV(

            measurements,

            MEASUREMENT_COLUMNS,

            "measurements"

        );

    };


    $("exportRecovery").onclick = () => {

        exportCSV(

            recoveryEvents,

            EVENT_COLUMNS,

            "recovery_events"

        );

    };


    // ======================================
    // SESSION MONITOR
    // ======================================

    function monitor() {

        if (

            recording

            && run

            && currentSession !== run.session

        ) {

            stopRecording("Session ended");

        }

        updatePanel();

    }


    // ======================================
    // START RESEARCH SERVICES
    // ======================================

    setInterval(recordSample, INTERVAL);

    setInterval(monitor, 500);

    updatePanel();

})();
