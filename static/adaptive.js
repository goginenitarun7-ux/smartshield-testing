
// ==========================================
// SMARTCARE SHIELD
// BACKGROUND ADAPTIVE ROI CONTROLLER
// ==========================================

(() => {

    const PROFILES = {

        balanced: {
            name: "Balanced",
            scale: 1,
            bitrate: 3500000
        },

        priority: {
            name: "ROI Priority",
            scale: 0.50,
            bitrate: 1800000
        },

        degraded: {
            name: "Degraded",
            scale: 0.25,
            bitrate: 850000
        },

        critical: {
            name: "Critical",
            scale: 0.125,
            bitrate: 400000
        }

    };

    let activeSession = null;

    let worker = null;
    let outputTrack = null;
    let sourceTrack = null;

    let regions = [];
    let roiReceivedAt = -Infinity;

    let profileName = "balanced";

    let candidateProfile = null;
    let candidateCount = 0;

    let bandwidth = null;
    let processingMs = null;
    let processingFPS = null;

    let lastWorkerFrame = -Infinity;

    let workerError = "";
    let bitrateError = "";

    let roiBusy = false;
    let networkBusy = false;

    let appliedCaps = new WeakMap();


    // ======================================
    // CREATE ADAPTIVE DASHBOARD
    // ======================================

    const panel =
        document.createElement("section");

    panel.className = "panel";

    panel.style.marginTop = "20px";

    panel.innerHTML = `
        <h3>Adaptive ROI Compression</h3>

        <p id="adaptiveStatus">
            Waiting for host
        </p>

        <label>Quality Control Mode</label>

        <select id="adaptiveMode"
            style="
                width:100%;
                padding:12px;
                margin:10px 0;
                background:#080f1c;
                color:white;
                border:1px solid #223249;
                border-radius:7px;
            ">

            <option value="auto">
                Automatic Network Adaptation
            </option>

            <option value="balanced">Balanced - Full Detail</option>

            <option value="priority">
                ROI Priority
            </option>

            <option value="degraded">
                Degraded Network
            </option>

            <option value="critical">
                Critical Network
            </option>

        </select>

        <div class="metric">
            <span>Processing Engine</span>
            <strong>Background Worker</strong>
        </div>

        <div class="metric">
            <span>Worker Status</span>
            <strong id="workerStatus">Offline</strong>
        </div>

        <div class="metric">
            <span>Host Tab Status</span>
            <strong id="tabStatus">—</strong>
        </div>

        <div class="metric">
            <span>Current Profile</span>
            <strong id="adaptiveProfile">—</strong>
        </div>

        <div class="metric">
            <span>Bandwidth Estimate</span>
            <strong id="adaptiveBandwidth">—</strong>
        </div>

        <div class="metric">
            <span>ROI Input Detail</span>
            <strong>100%</strong>
        </div>

        <div class="metric">
            <span>Background Linear Resolution</span>
            <strong id="backgroundQuality">—</strong>
        </div>

        <div class="metric">
            <span>Requested Bitrate Cap</span>
            <strong id="targetBitrate">—</strong>
        </div>

        <div class="metric">
            <span>Source ROI Count</span>
            <strong id="adaptiveRegions">0</strong>
        </div>

        <div class="metric">
            <span>Frame Processing Time</span>
            <strong id="processingTime">—</strong>
        </div>

        <div class="metric">
            <span>Worker Processing FPS</span>
            <strong id="processingFPS">—</strong>
        </div>

        <h4>Processed Outgoing Video</h4>

        <p>
            Preview before encoding and encryption.
        </p>
    `;

    document.querySelector(".monitor-grid")
        .after(panel);

    const modeSelect = $("adaptiveMode");


    // ======================================
    // PROCESSED VIDEO PREVIEW
    //
    // This element only displays the output.
    // It does not drive frame processing.
    // ======================================

    const preview =
        document.createElement("video");

    preview.autoplay = true;
    preview.muted = true;
    preview.playsInline = true;

    Object.assign(preview.style, {

        width: "100%",
        maxWidth: "640px",
        background: "#050a12",
        borderRadius: "8px",
        border: "1px solid #223249"

    });

    panel.appendChild(preview);


    // ======================================
    // CHECK BROWSER SUPPORT
    // ======================================

    function supported() {

        return (

            typeof MediaStreamTrackProcessor
                === "function"

            && typeof MediaStreamTrackGenerator
                === "function"

            && typeof Worker === "function"

            && typeof VideoFrame === "function"

            && typeof OffscreenCanvas
                === "function"

        );

    }


    // ======================================
    // SEND ROI AND QUALITY SETTINGS
    // ======================================

    function sendSettings() {

        if (!worker) return;

        const age =
            performance.now() - roiReceivedAt;

        worker.postMessage({

            type: "settings",

            scale: PROFILES[profileName].scale,

            regions: age < 2500 ? regions : [],

            ageMs: Number.isFinite(age)
                ? Math.max(0, age)
                : 100000

        });

    }


    // ======================================
    // STOP CURRENT VIDEO PROCESSING
    // ======================================

    function stopPipeline() {

        if (outputTrack) {

            outputTrack.stop();

            outputTrack = null;

        }

        if (worker) {

            worker.terminate();

            worker = null;

        }

        sourceTrack = null;

        preview.srcObject = null;

        processingFPS = null;
        processingMs = null;

        lastWorkerFrame = -Infinity;

    }


    // ======================================
    // REPORT PROCESSING ERRORS
    // ======================================

    function failPipeline(message) {

        workerError = message;

        if (outputTrack) {

            outputTrack.enabled = false;

        }

        if (worker) {

            worker.terminate();

            worker = null;

        }

        console.error(message);

        updatePanel();

    }


    // ======================================
    // CREATE BACKGROUND VIDEO PIPELINE
    // ======================================

    function createOutputTrack() {

        if (!cameraTrack) return null;

        if (
            outputTrack
            && outputTrack.readyState === "live"
            && sourceTrack === cameraTrack
            && worker
        ) {

            return outputTrack;

        }

        if (!supported()) {

            throw new Error(

                "Background media processing APIs "
                + "are unavailable in this browser."

            );

        }

        stopPipeline();

        workerError = "";

        sourceTrack = cameraTrack;

        try {

            // Read frames directly from camera.

            const processor =
                new MediaStreamTrackProcessor({

                    track: sourceTrack,

                    maxBufferSize: 1

                });


            // Generate outgoing video independently
            // of the visible HTML canvas.

            outputTrack =
                new MediaStreamTrackGenerator({

                    kind: "video"

                });

            outputTrack.enabled = false;

            outputTrack.contentHint = "detail";


            const thisWorker = new Worker(
                "/static/adaptive-worker.js"
            );

            worker = thisWorker;


            thisWorker.onmessage = event => {

                if (worker !== thisWorker) return;

                const data = event.data;

                if (data.type === "stats") {

                    processingFPS = data.fps;

                    processingMs =
                        data.processingMs;

                    lastWorkerFrame =
                        performance.now();

                    if (outputTrack) {

                        outputTrack.enabled =
                            Boolean(

                                sourceTrack?.enabled

                                && sourceTrack.readyState
                                    === "live"

                                && !workerError

                            );

                    }

                    updatePanel();

                }

                if (data.type === "error") {

                    failPipeline(

                        "Worker error: "
                        + data.message

                    );

                }

                if (data.type === "ended") {

                    failPipeline(
                        "Camera processing ended."
                    );

                }

            };


            thisWorker.onerror = event => {

                if (worker === thisWorker) {

                    failPipeline(

                        "Worker failed: "
                        + event.message

                    );

                }

            };


            // Transfer frame streams to worker.

            thisWorker.postMessage({

                type: "start",

                readable: processor.readable,

                writable: outputTrack.writable

            }, [

                processor.readable,

                outputTrack.writable

            ]);


            sendSettings();


            // Optional host preview.

            preview.srcObject =
                new MediaStream([outputTrack]);

            preview.play().catch(() => {});


            const track = sourceTrack;

            track.addEventListener(

                "ended",

                () => {

                    if (sourceTrack === track) {

                        failPipeline(
                            "Host camera disconnected."
                        );

                    }

                },

                { once: true }

            );

            return outputTrack;

        } catch (error) {

            stopPipeline();

            workerError =

                "Pipeline error: "
                + error.message;

            updatePanel();

            throw error;

        }

    }


    // ======================================
    // SESSION MANAGEMENT
    // ======================================

    function syncSession() {

        if (activeSession === currentSession) {

            return;

        }

        stopPipeline();

        activeSession = currentSession;

        regions = [];
        roiReceivedAt = -Infinity;

        profileName = "balanced";

        bandwidth = null;

        workerError = "";
        bitrateError = "";

        candidateProfile = null;
        candidateCount = 0;

        appliedCaps = new WeakMap();

        modeSelect.value = "auto";

    }


    const oldReset = resetSession;

    resetSession = function(message) {

        oldReset(message);

        syncSession();

        updatePanel();

    };


    // ======================================
    // EXISTING WEBRTC INTEGRATION
    // ======================================

    window.smartShieldOutgoingVideoTrack =
        function() {

            syncSession();

            // Viewer camera remains unchanged.

            if (currentSession?.role !== "host") {

                return cameraTrack;

            }

            // Host camera uses background processing.

            return createOutputTrack();

        };


    // ======================================
    // VALIDATE SHARED ROI
    // ======================================

    function validRegion(region) {

        return region

            && Number.isFinite(region.x)

            && Number.isFinite(region.y)

            && Number.isFinite(region.width)

            && Number.isFinite(region.height)

            && region.x >= 0

            && region.y >= 0

            && region.width > 0

            && region.height > 0

            && region.x + region.width <= 1.000001

            && region.y + region.height <= 1.000001;

    }


    // ======================================
    // SYNCHRONIZE ALL ROI REGIONS
    // ======================================

    async function refreshRegions() {

        syncSession();

        if (
            currentSession?.role !== "host"
            || roiBusy
        ) return;

        const session = currentSession;

        roiBusy = true;

        try {

            const data = await sessionAPI(

                "/api/sessions/"
                + session.session_id
                + "/roi"

            );

            if (currentSession !== session) return;

            const manual =
                data.manual_regions || [];

            const automatic =
                data.auto_enabled

                    ? data.auto_regions || []

                    : [];

            regions = [

                ...manual.map(item => item.region),

                ...automatic.map(item => item.region)

            ].filter(validRegion);

            roiReceivedAt = performance.now();

            sendSettings();

        } catch (error) {

            console.warn(
                "ROI synchronization:",
                error
            );

        } finally {

            roiBusy = false;

        }

    }


    // ======================================
    // NETWORK QUALITY PROFILE
    // ======================================

    function chooseProfile(mbps) {

        if (mbps === null) return profileName;

        if (mbps >= 2.5) return "balanced";

        if (mbps >= 1.2) return "priority";

        if (mbps >= 0.6) return "degraded";

        return "critical";

    }


    // ======================================
    // AUTOMATIC PROFILE ADAPTATION
    // ======================================

    function updateAutomaticProfile() {

        if (
            modeSelect.value !== "auto"
            || bandwidth === null
        ) return;

        const next = window.smartShieldRiskProfile?.(chooseProfile(bandwidth)) ?? chooseProfile(bandwidth);

        if (next === profileName) {

            candidateProfile = null;
            candidateCount = 0;

            return;

        }

        if (candidateProfile === next) {

            candidateCount++;

        } else {

            candidateProfile = next;

            candidateCount = 1;

        }

        if (candidateCount >= 2) {

            profileName = next;

            candidateProfile = null;
            candidateCount = 0;

            sendSettings();

        }

    }


    // ======================================
    // GET AVAILABLE WEBRTC BANDWIDTH
    // ======================================

    async function getBandwidth(peer) {

        try {

            const stats =
                await peer.pc.getStats();

            const transport =
                [...stats.values()].find(

                    item =>

                        item.type === "transport"

                        && item.selectedCandidatePairId

                );

            const pair = transport

                ? stats.get(
                    transport.selectedCandidatePairId
                )

                : null;

            const value =
                pair?.availableOutgoingBitrate;

            if (
                Number.isFinite(value)
                && value >= 0
            ) {

                return value / 1000000;

            }

        } catch {}

        return null;

    }


    // ======================================
    // APPLY WEBRTC BITRATE LIMIT
    // ======================================

    async function applyBitrateCap(peer, cap) {

        const sender = peer.videoSender;

        if (
            !sender
            || sender.track !== outputTrack
            || peer.pc.connectionState !== "connected"
        ) return;

        if (appliedCaps.get(sender) === cap) return;

        const parameters = sender.getParameters();

        if (!parameters.encodings?.length) return;

        for (const encoding of parameters.encodings) {

            encoding.maxBitrate = cap;

        }

        await sender.setParameters(parameters);

        appliedCaps.set(sender, cap);

    }


    // ======================================
    // NETWORK MONITORING LOOP
    // ======================================

    async function updateNetwork() {

        syncSession();

        if (
            currentSession?.role !== "host"
            || networkBusy
        ) return;

        const session = currentSession;

        networkBusy = true;

        try {

            const connected =
                [...peers.values()].filter(

                    peer =>

                        peer.pc.connectionState
                        === "connected"

                );

            const estimates =
                await Promise.all(

                    connected.map(getBandwidth)

                );

            if (currentSession !== session) return;

            const valid = estimates.filter(
                value => value !== null
            );

            bandwidth = valid.length

                ? Math.min(...valid)

                : null;

            updateAutomaticProfile();

            bitrateError = "";

            for (const peer of connected) {

                if (currentSession !== session) return;

                try {

                    await applyBitrateCap(

                        peer,

                        PROFILES[profileName].bitrate

                    );

                } catch (error) {

                    bitrateError =
                        "Bitrate cap could not be applied.";

                    console.warn(error);

                }

            }

            updatePanel();

        } finally {

            networkBusy = false;

        }

    }


    // ======================================
    // MANUAL QUALITY PROFILE
    // ======================================

    modeSelect.onchange = () => {

        if (currentSession?.role !== "host") return;

        candidateProfile = null;
        candidateCount = 0;

        profileName =

            modeSelect.value === "auto"

                ? chooseProfile(bandwidth)

                : modeSelect.value;

        sendSettings();

        updatePanel();

        updateNetwork();

    };


    // ======================================
    // CAMERA ON / OFF SYNCHRONIZATION
    // ======================================

    function checkCameraState() {

        syncSession();

        if (
            currentSession?.role === "host"
            && outputTrack
        ) {

            const enabled = Boolean(

                cameraTrack?.enabled

                && cameraTrack.readyState === "live"

                && worker

                && !workerError

                && performance.now()
                    - lastWorkerFrame < 5000

            );

            outputTrack.enabled = enabled;

        }

        updatePanel();

    }


    // ======================================
    // UPDATE DASHBOARD
    // ======================================

    function updatePanel() {

        const isHost =
            currentSession?.role === "host";

        const profile = PROFILES[profileName];

        const fresh =

            performance.now()
            - roiReceivedAt < 2500;

        const active =

            performance.now()
            - lastWorkerFrame < 5000;

        const cameraOn = Boolean(

            cameraTrack?.enabled

            && cameraTrack.readyState === "live"

        );

        modeSelect.disabled = !isHost;

        preview.style.display =
            isHost ? "block" : "none";


        $("tabStatus").textContent =

            isHost

                ? document.hidden
                    ? "Background"
                    : "Foreground"

                : "—";


        $("adaptiveProfile").textContent =

            isHost ? profile.name : "—";


        $("adaptiveBandwidth").textContent =

            isHost && bandwidth !== null

                ? bandwidth.toFixed(2) + " Mbps"

                : "—";


        $("backgroundQuality").textContent =

            isHost

                ? (
                    fresh && regions.length

                        ? profile.scale * 100

                        : 100
                ) + "%"

                : "—";


        $("targetBitrate").textContent =

            isHost

                ? (
                    profile.bitrate / 1000000
                ).toFixed(2) + " Mbps"

                : "—";


        $("adaptiveRegions").textContent =

            isHost && fresh

                ? regions.length

                : 0;


        $("processingTime").textContent =

            isHost
            && active
            && cameraOn
            && processingMs !== null

                ? processingMs.toFixed(2) + " ms"

                : "—";


        $("processingFPS").textContent =

            isHost
            && active
            && cameraOn
            && processingFPS !== null

                ? processingFPS.toFixed(1) + " FPS"

                : "—";


        let status = "Waiting for host session";

        let workerStatus = "Offline";

        if (currentSession?.role === "viewer") {

            status =
                "Host controls adaptive video quality.";

        } else if (isHost) {

            if (workerError) {

                status = workerError;

                workerStatus = "ERROR";

            } else if (!cameraOn) {

                status = "Host camera is off";

                workerStatus = "Camera OFF";

            } else if (!worker) {

                status = "Waiting for video pipeline";

                workerStatus = "Starting";

            } else if (!active) {

                status =
                    "Waiting for fresh worker frames";

                workerStatus = "Waiting";

            } else {

                workerStatus = "PROCESSING";

                status = document.hidden

                    ? "Background processing active"

                    : "Live processing active";

                if (!fresh) {

                    status +=

                        " | ROI unavailable — "
                        + "preserving full-frame detail";

                } else if (!regions.length) {

                    status += " | No ROI selected";

                }

            }

        }

        if (bitrateError && isHost) {

            status += " | " + bitrateError;

        }

        $("workerStatus").textContent =
            workerStatus;

        $("workerStatus").style.color =

            workerStatus === "PROCESSING"

                ? "#43dbbd"

                : workerStatus === "ERROR"

                    ? "#ff8181"

                    : "#8da2ba";

        $("adaptiveStatus").textContent = status;

        $("adaptiveStatus").style.color =

            workerError

                ? "#ff8181"

                : "#43dbbd";

    }


    // ======================================
    // VISIBILITY CHANGES
    // ======================================

    document.addEventListener(

        "visibilitychange",

        () => {

            sendSettings();

            refreshRegions();

            checkCameraState();

        }

    );


    // ======================================
    // START BACKGROUND CONTROLLER
    // ======================================

    setInterval(refreshRegions, 500);

    setInterval(updateNetwork, 2000);

    setInterval(checkCameraState, 250);

    updatePanel();

})();

