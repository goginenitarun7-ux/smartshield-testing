// Phase 04B: separate, receive-only H.264 laboratory path.
(() => {
    const originalJoin = joinBtn.onclick;
    const originalUpdate = updateSessionUI;
    const originalReset = resetSession;
    const originalSignal = handleSignal;
    const keyInput = joinBtn.parentElement.querySelector('input[type="password"]');
    const security = $("cryptoStatus")?.closest(".panel");
    if (!keyInput || !security || !originalJoin) {
        console.error("Phase 04B: expected encrypted join controls missing");
        return;
    }
    const algorithm = [...security.querySelectorAll(".metric")].find(
        row => row.querySelector("span")?.textContent.trim() === "Algorithm"
    )?.querySelector("strong");
    if (!algorithm) { console.error("Phase 04B: algorithm field missing"); return; }
    const defaultAlgorithm = algorithm.textContent;
    const mode = document.createElement("select");
    mode.id = "jetsonJoinSource";
    mode.setAttribute("aria-label", "Session source");
    mode.style.cssText = "display:block;width:100%;padding:12px;margin:8px 0;background:#101c2e;color:white;border:1px solid #30485e;border-radius:7px";
    mode.innerHTML = '<option value="browser">Browser Host - VP8 + AES-GCM</option><option value="jetson">Jetson Host - H.264 (DTLS-SRTP only)</option>';
    const note = document.createElement("p");
    note.style.cssText = "font-size:12px;color:#e9b86a";
    note.textContent = "Jetson lab: receive-only video. Additional application AES-GCM is NOT active. Use non-sensitive test video only.";
    keyInput.before(mode, note);
    function updateChoice() {
        const edge = mode.value === "jetson";
        keyInput.style.display = edge ? "none" : "";
        keyInput.disabled = edge;
        note.hidden = !edge;
        if (edge) keyInput.value = "";
    }
    mode.onchange = updateChoice;
    updateChoice();
    let joining = false;
    let statsBusy = false;
    const isEdge = () => currentSession?.source === "jetson" && currentSession.role === "viewer";
    function edgeSecurity(message, color = "#e9b86a") {
        algorithm.textContent = "DTLS-SRTP only (no app AES-GCM)";
        $("cryptoStatus").textContent = message;
        $("cryptoStatus").style.color = color;
        for (const id of ["encryptedVideo", "decryptedVideo", "encryptedAudio", "decryptedAudio", "encryptTime", "decryptTime", "cryptoFailures"]) {
            $(id).textContent = "—";
        }
        $("scrambleBtn").textContent = "App AES-GCM OFF";
        $("descrambleBtn").textContent = "App AES-GCM OFF";
        $("copyEncryptionKey").hidden = true;
    }
    updateSessionUI = function(data) {
        originalUpdate(data);
        if (isEdge()) {
            cameraBtn.disabled = true;
            micBtn.disabled = true;
            cameraBtn.textContent = "Receive only";
            micBtn.textContent = "Audio unavailable";
            playAudioBtn.hidden = true;
            if (signalingReady && data.host_online !== false) {
                $("sessionStatus").textContent = "Joined Jetson Host - receiver only";
            }
        }
    };
    // Keep the original encrypted browser join handler intact.
    joinBtn.onclick = async function(event) {
        if (currentSession || joining) return;
        if (mode.value === "browser") {
            joining = true;
            mode.disabled = true;
            try { await originalJoin.call(joinBtn, event); }
            finally { joining = false; mode.disabled = false; }
            return;
        }
        const name = $("viewerName").value.trim();
        const code = $("joinCode").value.trim().toUpperCase();
        if (!name || !code) { alert("Enter your name and Jetson session code"); return; }
        if (!window.RTCPeerConnection || !RTCRtpReceiver.getCapabilities("video")?.codecs.some(c => c.mimeType.toLowerCase() === "video/h264")) {
            alert("H.264 WebRTC is unavailable in this browser. Try Chrome or Edge."); return;
        }
        joining = true;
        startBtn.disabled = joinBtn.disabled = mode.disabled = true;
        try {
            const data = await sessionAPI("/api/sessions/join", "POST", {name, code, source:"jetson"});
            currentSession = data;
            if (data.source !== "jetson" || data.media_security_policy !== "dtls_srtp_only" || data.role !== "viewer") {
                await performAction("leave");
                resetSession("Unexpected session policy");
                throw new Error("Jetson session security policy mismatch");
            }
            updateSessionUI(data);
            clearVideo("Waiting for Jetson H.264 offer");
            setVideoStatus("WAITING FOR EDGE", "#e9b86a");
            $("encodingMode").textContent = "H.264 requested";
            edgeSecurity("Waiting for WebRTC connection - app AES-GCM disabled");
            connectSignaling();
        } catch (error) {
            if (isEdge()) { await performAction("leave"); if (isEdge()) resetSession(); }
            alert(error.status === 404
                ? "Jetson invitation not found. Verify the current code and backend URL with the host; the old session may have ended."
                : error.message);
        } finally { joining = false; startBtn.disabled = joinBtn.disabled = mode.disabled = false; }
    };
    resetSession = function(message) {
        originalReset(message);
        algorithm.textContent = defaultAlgorithm;
        updateChoice();
    };
    function h264Video(sdp) {
        if (typeof sdp !== "string" || sdp.length > 65536) return false;
        const sections = sdp.replace(/\r/g, "").split(/\nm=/).slice(1);
        const active = sections.filter(s => s.split(/\s+/)[1] !== "0");
        if (active.length !== 1 || !active[0].startsWith("video ")) return false;
        const payloads = new Set(active[0].split("\n")[0].split(/\s+/).slice(3));
        return active[0].split("\n").some(line => {
            const match = /^a=rtpmap:(\d+) H264\/90000$/i.exec(line);
            return match && payloads.has(match[1]);
        });
    }
    async function acceptOffer(id, offer) {
        const session = currentSession;
        if (!isEdge() || !session.participants.some(p => p.id === id && p.role === "host")) return;
        if (offer?.type !== "offer" || !h264Video(offer.sdp)) {
            console.warn("Rejected invalid Jetson H.264 offer");
            if (!peers.has(id)) edgeSecurity("Expected one active H.264 video media section", "#ff8181");
            return;
        }
        let peer;
        try {
            // Signaling messages are processed serially by app.js. Validate
            // the replacement offer before closing the previous receiver.
            if (peers.has(id)) closePeer(id);
            peer = createPeer(id);
            const pc = peer.pc;
            const live = () => currentSession === session && peers.get(id) === peer;
            const localIce = [];
            let answerSent = false;
            // Send the answer first; then trickle any gathered candidates.
            pc.onicecandidate = event => {
                if (!live() || !event.candidate) return;
                const candidate = event.candidate.toJSON();
                if (answerSent) sendSignal("ice_candidate", id, candidate);
                else localIce.push(candidate);
            };
            await pc.setRemoteDescription({type:"offer",sdp:offer.sdp});
            if (!live()) return;
            const codecs = RTCRtpReceiver.getCapabilities("video").codecs.filter(c => c.mimeType.toLowerCase() === "video/h264");
            for (const t of pc.getTransceivers()) {
                if (t.receiver.track.kind !== "video") throw new Error("Video-only session required");
                t.direction = "recvonly";
                t.setCodecPreferences(codecs);
            }
            await flushIce(id);
            const answer = await pc.createAnswer();
            if (!h264Video(answer.sdp) || !/^a=recvonly\r?$/m.test(answer.sdp)) throw new Error("No compatible receive-only H.264 codec in SDP answer");
            await pc.setLocalDescription(answer);
            if (!live()) return;
            if (socket?.readyState !== WebSocket.OPEN) throw new Error("Signaling disconnected");
            sendSignal("answer", id, pc.localDescription.toJSON());
            answerSent = true;
            for (const candidate of localIce) sendSignal("ice_candidate", id, candidate);
            edgeSecurity("H.264 answer sent - waiting for decoded video");
        } catch (error) {
            if (currentSession === session) {
                if (peer && peers.get(id) === peer) closePeer(id);
                pendingIce.delete(id);
                clearVideo("H.264 negotiation failed");
                edgeSecurity("Jetson negotiation failed: " + error.message, "#ff8181");
                console.error(error);
            }
        }
    }
    handleSignal = async function(message) {
        if (isEdge()) {
            if (message.type === "offer") return acceptOffer(message.sender, message.payload);
            if (message.type === "ice_candidate") {
                if (!currentSession.participants.some(p => p.id === message.sender && p.role === "host")) return;
                if ((pendingIce.get(message.sender)?.length || 0) >= 128) return;
                return receiveIce(message.sender, message.payload);
            }
        }
        return originalSignal(message);
    };
    // A sustained transport failure triggers the existing authenticated
    // signaling recovery path, never a second independent retry timer.
    const failureSince = new WeakMap();
    let lastMediaRecovery = -Infinity;
    let recoverySession = null;
    setInterval(() => {
        if (recoverySession !== currentSession) {
            recoverySession = currentSession;
            lastMediaRecovery = -Infinity;
        }
        if (!isEdge() || !signalingReady || socket?.readyState !== WebSocket.OPEN) return;
        const now = performance.now();
        for (const peer of peers.values()) {
            const pc = peer.pc;
            const failed = pc.connectionState === "failed" || pc.iceConnectionState === "failed";
            const disconnected = pc.connectionState === "disconnected" || pc.iceConnectionState === "disconnected";
            if (!failed && !disconnected) {
                failureSince.delete(pc);
                continue;
            }
            if (!failureSince.has(pc)) failureSince.set(pc, now);
            if (now - lastMediaRecovery < 15000) continue;
            if (failed || now - failureSince.get(pc) >= 8000) {
                lastMediaRecovery = now;
                console.warn("Jetson transport interrupted; reconnecting signaling for a fresh offer");
                socket.close(4000, "Jetson media recovery");
                break;
            }
        }
    }, 1000);
    // Confirm negotiated codec from actual inbound statistics, not just the SDP.
    setInterval(async () => {
        if (!isEdge() || statsBusy) return;
        const session = currentSession;
        const peer = [...peers.values()][0];
        if (!peer) return;
        statsBusy = true;
        try {
            const stats = await peer.pc.getStats();
            if (currentSession !== session || ![...peers.values()].includes(peer)) return;
            let inbound;
            for (const item of stats.values()) {
                if (item.type === "inbound-rtp" && (item.kind || item.mediaType) === "video" && item.framesDecoded > 0) { inbound = item; break; }
            }
            const codec = inbound && stats.get(inbound.codecId)?.mimeType;
            if (codec?.toLowerCase() === "video/h264") {
                $("encodingMode").textContent = "H.264 / DTLS-SRTP";
                edgeSecurity(peer.pc.connectionState === "connected" ? "H.264 decoded - DTLS-SRTP active; no app AES-GCM" : "H.264 previously decoded - connection " + peer.pc.connectionState, peer.pc.connectionState === "connected" ? "#43dbbd" : "#e9b86a");
            } else if (codec) {
                closePeer([...peers.entries()].find(([,p]) => p === peer)[0]);
                edgeSecurity("Unexpected codec: " + codec, "#ff8181");
            }
        } catch (error) { console.warn("Jetson codec stats:", error.message); }
        finally { statsBusy = false; }
    }, 1000);
})();
