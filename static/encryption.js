
// ==========================================
// SMARTCARE SHIELD
// AUTOMATIC MEDIA ENCRYPTION
// ==========================================

(() => {

    let encryptionKey = null;
    let cryptoWorker = null;

    const cryptoStats = new Map();

    const originalStart = startBtn.onclick;
    const originalJoin = joinBtn.onclick;

    const originalReset = resetSession;


    // ======================================
    // ENCRYPTION DASHBOARD
    // ======================================

    const securityPanel =
        document.createElement("section");

    securityPanel.className = "panel";
    securityPanel.style.marginTop = "20px";

    securityPanel.innerHTML = `
        <h3>Media Security</h3>

        <p id="cryptoStatus">
            Encryption inactive
        </p>

        <div class="metric">
            <span>Algorithm</span>
            <strong>AES-256-GCM</strong>
        </div>

        <div class="metric">
            <span>Video frames encrypted</span>
            <strong id="encryptedVideo">0</strong>
        </div>

        <div class="metric">
            <span>Video frames decrypted</span>
            <strong id="decryptedVideo">0</strong>
        </div>

        <div class="metric">
            <span>Audio frames encrypted</span>
            <strong id="encryptedAudio">0</strong>
        </div>

        <div class="metric">
            <span>Audio frames decrypted</span>
            <strong id="decryptedAudio">0</strong>
        </div>

        <div class="metric">
            <span>Encryption time / frame</span>
            <strong id="encryptTime">— ms</strong>
        </div>

        <div class="metric">
            <span>Decryption time / frame</span>
            <strong id="decryptTime">— ms</strong>
        </div>

        <div class="metric">
            <span>Failed media frames</span>
            <strong id="cryptoFailures">0</strong>
        </div>

        <p>
            Counters update periodically.
            Failed frames are discarded.
        </p>

        <button id="copyEncryptionKey" hidden>
            Copy Encryption Key
        </button>
    `;

    document.querySelector(".monitor-grid")
        .after(securityPanel);


    // ======================================
    // VIEWER ENCRYPTION KEY INPUT
    // ======================================

    const keyInput = document.createElement("input");

    keyInput.type = "password";

    keyInput.placeholder =
        "Enter host's encryption key";

    keyInput.maxLength = 64;
    keyInput.autocomplete = "off";

    joinBtn.before(keyInput);


    // ======================================
    // EXISTING SCRAMBLE BUTTONS
    // ======================================

    const scrambleBtn = $("scrambleBtn");

    const descrambleBtn = $("descrambleBtn");

    scrambleBtn.textContent = "Auto Encrypt";
    descrambleBtn.textContent = "Auto Decrypt";

    scrambleBtn.disabled = true;
    descrambleBtn.disabled = true;


    // ======================================
    // BROWSER SUPPORT
    // ======================================

    function supported() {

        return Boolean(

            window.isSecureContext

            && window.crypto?.subtle

            && window.RTCRtpScriptTransform

            && window.Worker

        );

    }


    function checkSupport() {

        if (!supported()) {

            alert(

                "Media encryption is not supported. "
                + "Use an updated Chrome or Edge "
                + "browser on localhost or HTTPS."

            );

            return false;

        }

        return true;

    }


    // ======================================
    // GENERATE 256-BIT KEY
    // ======================================

    function generateKey() {

        const bytes = crypto.getRandomValues(
            new Uint8Array(32)
        );

        return Array.from(

            bytes,

            byte => byte.toString(16)
                .padStart(2, "0")

        ).join("");

    }


    // ======================================
    // ENCRYPTION STATISTICS
    // ======================================

    function updateStats() {

        let ev = 0;
        let dv = 0;

        let ea = 0;
        let da = 0;

        let failures = 0;

        let encryptionMs = 0;
        let decryptionMs = 0;

        let encryptionCount = 0;
        let decryptionCount = 0;

        for (const stats of cryptoStats.values()) {

            failures += stats.failed;

            if (stats.operation === "encrypt") {

                if (stats.kind === "video") {

                    ev += stats.processed;

                } else {

                    ea += stats.processed;

                }

            } else {

                if (stats.kind === "video") {

                    dv += stats.processed;

                } else {

                    da += stats.processed;

                }

            }

            // Show video processing latency.

            if (
                stats.kind === "video"
                && stats.averageMs !== null
            ) {

                if (stats.operation === "encrypt") {

                    encryptionMs +=
                        stats.averageMs * stats.processed;

                    encryptionCount += stats.processed;

                } else {

                    decryptionMs +=
                        stats.averageMs * stats.processed;

                    decryptionCount += stats.processed;

                }

            }

        }


        $("encryptedVideo").textContent =
            ev.toLocaleString();

        $("decryptedVideo").textContent =
            dv.toLocaleString();

        $("encryptedAudio").textContent =
            ea.toLocaleString();

        $("decryptedAudio").textContent =
            da.toLocaleString();

        $("cryptoFailures").textContent =
            failures.toLocaleString();


        $("encryptTime").textContent =

            encryptionCount > 0

                ? (
                    encryptionMs / encryptionCount
                ).toFixed(3) + " ms"

                : "— ms";


        $("decryptTime").textContent =

            decryptionCount > 0

                ? (
                    decryptionMs / decryptionCount
                ).toFixed(3) + " ms"

                : "— ms";


        if (failures > 0) {

            $("cryptoStatus").textContent =

                "Encrypted media: "
                + failures
                + " frames failed processing. "
                + "Check the encryption key.";

            $("cryptoStatus").style.color =
                "#ff8181";

        } else if (ev + dv + ea + da > 0) {

            $("cryptoStatus").textContent =
                "● AES-GCM media processing active";

            $("cryptoStatus").style.color =
                "#43dbbd";

        }

    }


    // ======================================
    // INITIALIZE CRYPTO WORKER
    // ======================================

    function initializeEncryption(key) {

        if (cryptoWorker) {

            cryptoWorker.terminate();

        }

        encryptionKey = key;

        cryptoStats.clear();

        updateStats();

        const worker = new Worker(

            "/static/crypto-worker.js"

        );

        cryptoWorker = worker;

        worker.onmessage = event => {

            if (cryptoWorker !== worker) return;

            const data = event.data;

            if (data.type === "crypto_stats") {

                cryptoStats.set(
                    data.id,
                    data
                );

                updateStats();

            }

        };


        worker.onerror = event => {

            if (cryptoWorker !== worker) return;

            console.error(
                "Encryption worker error:",
                event.message
            );

            resetSession(
                "Encryption engine failed"
            );

            alert(
                "Encryption failed. Session closed."
            );

        };

    }


    // ======================================
    // COPY SECRET KEY
    // ======================================

    $("copyEncryptionKey").onclick = async () => {

        if (
            !encryptionKey
            || currentSession?.role !== "host"
        ) return;

        try {

            await navigator.clipboard.writeText(
                encryptionKey
            );

            alert(
                "Encryption key copied. "
                + "Share only with authorized viewers."
            );

        } catch {

            prompt(
                "Copy this secret encryption key:",
                encryptionKey
            );

        }

    };


    // ======================================
    // UPDATE SECURITY STATUS
    // ======================================

    function showEncryptionReady() {

        $("cryptoStatus").textContent =
            "Encryption ready — waiting for media";

        $("cryptoStatus").style.color =
            "#43dbbd";

        scrambleBtn.textContent =
            "Auto Encrypt ON";

        descrambleBtn.textContent =
            "Auto Decrypt ON";

        scrambleBtn.style.color = "#43dbbd";

        descrambleBtn.style.color = "#43dbbd";

        $("encodingMode").textContent =
            "VP8 + AES-GCM";

        $("copyEncryptionKey").hidden =

            currentSession?.role !== "host";

    }


    // ======================================
    // HOST SESSION WITH FRESH KEY
    // ======================================

    startBtn.onclick = async event => {

        if (currentSession) return;

        if (!checkSupport()) return;

        if (!$("hostName").value.trim()) {

            alert("Enter your name");

            return;

        }

        try {

            initializeEncryption(
                generateKey()
            );

            await originalStart.call(
                startBtn,
                event
            );

            if (currentSession) {

                showEncryptionReady();

            } else {

                clearEncryption();

            }

        } catch (error) {

            resetSession("Encryption setup failed");

            alert(error.message);

        }

    };


    // ======================================
    // VIEWER JOINS WITH SECRET KEY
    // ======================================

    joinBtn.onclick = async event => {

        if (currentSession) return;

        if (!checkSupport()) return;

        const key = keyInput.value
            .trim()
            .toLowerCase();

        if (!/^[a-f0-9]{64}$/.test(key)) {

            alert(

                "Enter the 64-character "
                + "encryption key from the host."

            );

            return;

        }

        try {

            initializeEncryption(key);

            await originalJoin.call(
                joinBtn,
                event
            );

            if (currentSession) {

                keyInput.value = "";

                showEncryptionReady();

            } else {

                clearEncryption();

            }

        } catch (error) {

            resetSession("Encryption setup failed");

            alert(error.message);

        }

    };


    // ======================================
    // RESTRICT CODECS
    // ======================================

    function configureCodec(
        transceiver,
        kind
    ) {

        const codecName = kind === "video"

            ? "video/vp8"

            : "audio/opus";

        const capabilities =
            RTCRtpReceiver.getCapabilities(kind);

        const codecs = capabilities.codecs.filter(

            codec =>

                codec.mimeType.toLowerCase()
                === codecName

        );

        if (!codecs.length) {

            throw new Error(

                "Required codec not supported: "
                + codecName

            );

        }

        transceiver.setCodecPreferences(codecs);

    }


    // ======================================
    // ATTACH ENCRYPTION OR DECRYPTION
    // ======================================

    function attachTransform(

        endpoint,
        operation,
        kind,
        peerId

    ) {

        if (endpoint.transform) return;

        if (
            !cryptoWorker
            || !encryptionKey
            || !currentSession
        ) {

            throw new Error(
                "Encryption is not initialized"
            );

        }

        const selfId = currentSession.self_id;

        const senderId = operation === "encrypt"

            ? selfId

            : peerId;

        const receiverId = operation === "encrypt"

            ? peerId

            : selfId;


        endpoint.transform =
            new RTCRtpScriptTransform(

                cryptoWorker,

                {

                    id: crypto.randomUUID(),

                    operation: operation,

                    kind: kind,

                    key: encryptionKey,

                    sessionId:
                        currentSession.session_id,

                    context:
                        senderId
                        + ">"
                        + receiverId
                        + ":"
                        + kind

                }

            );

    }


    function protectTransceiver(
        transceiver,
        peerId
    ) {

        const kind =
            transceiver.receiver.track.kind;

        attachTransform(

            transceiver.sender,
            "encrypt",
            kind,
            peerId

        );

        attachTransform(

            transceiver.receiver,
            "decrypt",
            kind,
            peerId

        );

    }


    // ======================================
    // REPORT MEDIA SETUP FAILURE
    // ======================================

    function mediaError(peerId, error) {

        console.error(
            "Secure media setup:",
            error
        );

        closePeer(peerId);

        $("cryptoStatus").textContent =
            "Secure media error: " + error.message;

        $("cryptoStatus").style.color =
            "#ff8181";

        if (currentSession?.role === "viewer") {

            clearVideo(
                "Encrypted connection failed"
            );

        }

    }


    // ======================================
    // REPLACE HOST OFFER FUNCTION
    // ======================================

    createOffer = async function(peerId) {

        if (
            !currentSession
            || currentSession.role !== "host"
            || peers.has(peerId)
        ) return;

        const activeSession = currentSession;

        try {

            if (!cryptoWorker || !encryptionKey) {

                throw new Error(
                    "Encryption not ready"
                );

            }

            const peer = createPeer(peerId);

            const pc = peer.pc;


            // Video transceiver

            const vt = pc.addTransceiver(

                "video",

                { direction: "sendrecv" }

            );

            configureCodec(vt, "video");

            protectTransceiver(vt, peerId);

            peer.videoSender = vt.sender;


            // Audio transceiver

            const at = pc.addTransceiver(

                "audio",

                { direction: "sendrecv" }

            );

            configureCodec(at, "audio");

            protectTransceiver(at, peerId);

            peer.audioSender = at.sender;


            // Attach media only AFTER encryption
            // transforms are installed.

            if (cameraTrack) {

                await peer.videoSender.replaceTrack(window.smartShieldOutgoingVideoTrack());

            }

            if (microphoneTrack) {

                await peer.audioSender.replaceTrack(
                    microphoneTrack
                );

            }


            const offer = await pc.createOffer();

            await pc.setLocalDescription(offer);

            if (
                currentSession === activeSession
                && peers.get(peerId) === peer
            ) {

                sendSignal(

                    "offer",

                    peerId,

                    pc.localDescription.toJSON()

                );

            }

        } catch (error) {

            if (currentSession === activeSession) {

                mediaError(peerId, error);

            }

        }

    };


    // ======================================
    // REPLACE VIEWER OFFER HANDLER
    // ======================================

    receiveOffer = async function(
        peerId,
        offer
    ) {

        if (
            !currentSession
            || currentSession.role !== "viewer"
        ) return;

        const activeSession = currentSession;

        try {

            if (!cryptoWorker || !encryptionKey) {

                throw new Error(
                    "Encryption not ready"
                );

            }

            if (peers.has(peerId)) {

                closePeer(peerId);

            }

            const peer = createPeer(peerId);

            const pc = peer.pc;


            // Install receiver transform as soon
            // as the remote track is created.

            const originalTrackHandler = pc.ontrack;

            pc.ontrack = event => {

                try {

                    attachTransform(

                        event.receiver,

                        "decrypt",

                        event.track.kind,

                        peerId

                    );

                    originalTrackHandler.call(
                        pc,
                        event
                    );

                } catch (error) {

                    mediaError(peerId, error);

                }

            };


            await pc.setRemoteDescription(offer);

            if (
                currentSession !== activeSession
                || peers.get(peerId) !== peer
            ) return;


            for (
                const transceiver
                of pc.getTransceivers()
            ) {

                const kind =
                    transceiver.receiver.track.kind;

                configureCodec(
                    transceiver,
                    kind
                );

                protectTransceiver(
                    transceiver,
                    peerId
                );

                transceiver.direction =
                    "sendrecv";


                if (kind === "video") {

                    peer.videoSender =
                        transceiver.sender;

                    if (cameraTrack) {

                        await peer.videoSender
                            .replaceTrack(window.smartShieldOutgoingVideoTrack());

                    }

                }


                if (kind === "audio") {

                    peer.audioSender =
                        transceiver.sender;

                    if (microphoneTrack) {

                        await peer.audioSender
                            .replaceTrack(
                                microphoneTrack
                            );

                    }

                }

            }


            await flushIce(peerId);

            const answer = await pc.createAnswer();

            await pc.setLocalDescription(answer);

            if (
                currentSession === activeSession
                && peers.get(peerId) === peer
            ) {

                sendSignal(

                    "answer",

                    peerId,

                    pc.localDescription.toJSON()

                );

            }

        } catch (error) {

            if (currentSession === activeSession) {

                mediaError(peerId, error);

            }

        }

    };


    // ======================================
    // CLEAR ENCRYPTION STATE
    // ======================================

    function clearEncryption() {

        if (cryptoWorker) {

            cryptoWorker.terminate();

            cryptoWorker = null;

        }

        encryptionKey = null;

        keyInput.value = "";

        cryptoStats.clear();

        updateStats();

        scrambleBtn.textContent = "Auto Encrypt";

        descrambleBtn.textContent = "Auto Decrypt";

        scrambleBtn.style.color = "";

        descrambleBtn.style.color = "";

        $("cryptoStatus").textContent =
            "Encryption inactive";

        $("cryptoStatus").style.color =
            "#8da2ba";

        $("encodingMode").textContent = "—";

        $("copyEncryptionKey").hidden = true;

    }


    // ======================================
    // CLEAN UP WHEN SESSION ENDS
    // ======================================

    resetSession = function(
        message = "No active session"
    ) {

        originalReset(message);

        clearEncryption();

    };

})();

