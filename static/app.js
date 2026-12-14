
// SMARTCARE SHIELD
// REC-01.3 — Automatic Host Reconnection

const $ = id => document.getElementById(id);

const video = $("liveVideo");
const videoContainer = $("videoContainer");
const videoPlaceholder = $("videoPlaceholder");
const videoStatus = $("videoStatus");

const startBtn = $("startBtn");
const joinBtn = $("joinBtn");
const micBtn = $("micBtn");
const lockBtn = $("lockBtn");
const leaveBtn = $("leaveBtn");

const sessionGrid = document.querySelector(".session-grid");

let currentSession = null;
let socket = null;
let cameraTrack = null;
let microphoneTrack = null;
let isRefreshing = false;
let micBusy = false;
let cameraBusy = false;

// REC-01.3 Recovery variables
let hostRetryTimer = null;
let hostRetryDelay = 1000;
let signalingReady = false;

const peers = new Map();
const pendingIce = new Map();

// ==========================================
// CAMERA BUTTON
// ==========================================

const cameraBtn = document.createElement("button");

cameraBtn.textContent = "Camera OFF";
cameraBtn.disabled = true;

document.querySelector(".video-controls")
    .prepend(cameraBtn);

// ==========================================
// AUDIO PLAYBACK BUTTON
// ==========================================

const playAudioBtn = document.createElement("button");

playAudioBtn.textContent = "Enable Received Audio";
playAudioBtn.hidden = true;

document.querySelector(".video-controls")
    .appendChild(playAudioBtn);

playAudioBtn.onclick = async () => {
    try {
        await Promise.all(
            [...peers.values()]
                .filter(peer => peer.audio)
                .map(peer => peer.audio.play())
        );

        playAudioBtn.textContent = "Audio Enabled";

    } catch (error) {
        alert("Audio error: " + error.message);
    }
};

// ==========================================
// VIEWER VIDEO PANEL
// ==========================================

const viewerPanel = document.createElement("section");

viewerPanel.className = "panel";
viewerPanel.style.marginTop = "20px";
viewerPanel.hidden = true;

const viewerHeading = document.createElement("h3");
viewerHeading.textContent = "Participant Cameras";

const viewerGrid = document.createElement("div");

viewerGrid.style.display = "grid";
viewerGrid.style.gridTemplateColumns =
    "repeat(auto-fit, minmax(150px, 1fr))";
viewerGrid.style.gap = "12px";

viewerPanel.append(viewerHeading, viewerGrid);

document.querySelector(".monitor-grid")
    .after(viewerPanel);

// ==========================================
// VIEWER SELF PREVIEW
// ==========================================

const selfPreview = document.createElement("video");

selfPreview.autoplay = true;
selfPreview.playsInline = true;
selfPreview.muted = true;

Object.assign(selfPreview.style, {
    position: "absolute",
    right: "12px",
    bottom: "12px",
    width: "25%",
    height: "auto",
    aspectRatio: "4 / 3",
    objectFit: "cover",
    border: "2px solid #43dbbd",
    borderRadius: "8px",
    background: "#050a12",
    zIndex: "5",
    display: "none"
});

videoContainer.appendChild(selfPreview);

// ==========================================
// SERVER STATUS
// ==========================================

async function checkServer() {
    try {
        const response = await fetch("/api/status");

        if (!response.ok) throw new Error();

        const data = await response.json();

        if (data.server !== "online") {
            throw new Error();
        }

        $("serverStatus").textContent =
            "● Server Connected";

        $("serverStatus").style.color = "#43dbbd";

    } catch {
        $("serverStatus").textContent =
            "● Server Offline";

        $("serverStatus").style.color = "#ff6464";
    }
}

checkServer();
setInterval(checkServer, 5000);

// ==========================================
// FULL SCREEN
// ==========================================

$("fullscreenBtn").onclick = async () => {
    try {
        if (!document.fullscreenElement) {
            await videoContainer.requestFullscreen();
        } else {
            await document.exitFullscreen();
        }
    } catch (error) {
        console.error(error);
    }
};

// ==========================================
// BACKEND API
// ==========================================

async function sessionAPI(
    url,
    method = "GET",
    body = null
) {
    const headers = {
        "Content-Type": "application/json"
    };

    if (currentSession) {
        headers.Authorization =
            "Bearer " + currentSession.token;
    }

    const options = { method, headers };

    if (body !== null) {
        options.body = JSON.stringify(body);
    }

    const response = await fetch(url, options);
    const data = await response.json();

    if (!response.ok) {
        const error = new Error(
            typeof data.detail === "string"
                ? data.detail
                : "Request failed"
        );

        error.status = response.status;

        throw error;
    }

    return data;
}

// ==========================================
// MAIN VIDEO DISPLAY
// ==========================================

function setVideoStatus(
    text,
    color = "#43dbbd"
) {
    videoStatus.textContent = text;
    videoStatus.style.color = color;
}

function showVideo(stream) {
    video.muted = true;
    video.srcObject = stream;

    videoPlaceholder.style.display = "none";

    video.play().catch(console.error);
}

function clearVideo(
    message = "No Active Video Stream"
) {
    video.srcObject = null;

    videoPlaceholder.style.display = "flex";

    videoPlaceholder.querySelector("h3")
        .textContent = message;

    videoPlaceholder.querySelector("p")
        .textContent = "Waiting for video";

    setVideoStatus("OFFLINE", "#ff8181");
}

// ==========================================
// CAMERA PREVIEW
// ==========================================

function updateCameraPreview() {
    const enabled =
        cameraTrack &&
        cameraTrack.enabled &&
        cameraTrack.readyState === "live";

    cameraBtn.textContent =
        enabled ? "Camera ON" : "Camera OFF";

    cameraBtn.style.color =
        enabled ? "#43dbbd" : "";

    if (!currentSession) return;

    if (currentSession.role === "host") {
        if (enabled) {
            showVideo(
                new MediaStream([cameraTrack])
            );

            setVideoStatus("LOCAL PREVIEW");
        } else {
            clearVideo("Host camera is off");

            setVideoStatus(
                "CAMERA OFF",
                "#ff8181"
            );
        }

    } else {
        if (enabled) {
            selfPreview.srcObject =
                new MediaStream([cameraTrack]);

            selfPreview.style.display = "block";

            selfPreview.play().catch(console.error);

        } else {
            selfPreview.srcObject = null;
            selfPreview.style.display = "none";
        }
    }
}

// ==========================================
// GET CAMERA
// ==========================================

async function getCamera() {
    const stream =
        await navigator.mediaDevices.getUserMedia({
            video: {
                width: { ideal: 640 },
                height: { ideal: 480 },
                frameRate: { ideal: 30 }
            },
            audio: false
        });

    return stream.getVideoTracks()[0];
}

function watchCamera(track) {
    track.onended = () => {
        if (cameraTrack !== track) return;

        cameraTrack = null;

        updateCameraPreview();
    };
}

// ==========================================
// CREATE HOST SESSION
// ==========================================

startBtn.onclick = async () => {
    const name = $("hostName").value.trim();

    if (!name) {
        alert("Enter your name");
        return;
    }

    startBtn.disabled = true;
    joinBtn.disabled = true;

    try {
        cameraTrack = await getCamera();

        watchCamera(cameraTrack);

        currentSession = await sessionAPI(
            "/api/sessions",
            "POST",
            { name }
        );

        updateSessionUI(currentSession);
        updateCameraPreview();

        connectSignaling();

    } catch (error) {
        if (cameraTrack) {
            cameraTrack.stop();
            cameraTrack = null;
        }

        if (currentSession) {
            await performAction("end");
        }

        alert(error.message);

    } finally {
        startBtn.disabled = false;
        joinBtn.disabled = false;
    }
};

// ==========================================
// JOIN VIEWER SESSION
// ==========================================

joinBtn.onclick = async () => {
    const name = $("viewerName").value.trim();

    const code = $("joinCode")
        .value.trim().toUpperCase();

    if (!name || !code) {
        alert("Enter your name and session code");
        return;
    }

    startBtn.disabled = true;
    joinBtn.disabled = true;

    try {
        currentSession = await sessionAPI(
            "/api/sessions/join",
            "POST",
            { name, code }
        );

        updateSessionUI(currentSession);

        clearVideo("Connecting to host");

        setVideoStatus(
            "CONNECTING",
            "#f5ba65"
        );

        connectSignaling();

    } catch (error) {
        alert(error.message);

    } finally {
        startBtn.disabled = false;
        joinBtn.disabled = false;
    }
};

// ==========================================
// CAMERA ON / OFF
// ==========================================

cameraBtn.onclick = async () => {
    if (!currentSession || cameraBusy) return;

    const activeSession = currentSession;

    cameraBusy = true;
    cameraBtn.disabled = true;

    try {
        if (
            !cameraTrack ||
            cameraTrack.readyState === "ended"
        ) {
            const track = await getCamera();

            if (currentSession !== activeSession) {
                track.stop();
                return;
            }

            cameraTrack = track;

            watchCamera(track);

            for (const peer of peers.values()) {
                if (
                    peer.videoSender &&
                    peer.pc.signalingState !== "closed"
                ) {
                    await peer.videoSender.replaceTrack(
                        window.smartShieldOutgoingVideoTrack()
                    ).catch(console.error);
                }
            }

        } else {
            cameraTrack.enabled =
                !cameraTrack.enabled;
        }

        updateCameraPreview();

    } catch (error) {
        alert("Camera error: " + error.message);

    } finally {
        cameraBusy = false;
        cameraBtn.disabled = !currentSession;
    }
};

// ==========================================
// MICROPHONE ON / OFF
// ==========================================

micBtn.textContent = "Mic OFF";

micBtn.onclick = async () => {
    if (!currentSession || micBusy) return;

    const activeSession = currentSession;

    micBusy = true;
    micBtn.disabled = true;

    try {
        if (
            !microphoneTrack ||
            microphoneTrack.readyState === "ended"
        ) {
            const stream =
                await navigator.mediaDevices.getUserMedia({
                    video: false,
                    audio: {
                        echoCancellation: true,
                        noiseSuppression: true,
                        autoGainControl: true
                    }
                });

            const track = stream.getAudioTracks()[0];

            if (currentSession !== activeSession) {
                track.stop();
                return;
            }

            microphoneTrack = track;

            track.onended = () => {
                if (microphoneTrack === track) {
                    microphoneTrack = null;

                    micBtn.textContent = "Mic OFF";
                    micBtn.style.color = "";
                }
            };

            for (const peer of peers.values()) {
                if (
                    peer.audioSender &&
                    peer.pc.signalingState !== "closed"
                ) {
                    await peer.audioSender.replaceTrack(
                        microphoneTrack
                    ).catch(console.error);
                }
            }

        } else {
            microphoneTrack.enabled =
                !microphoneTrack.enabled;
        }

        const enabled = microphoneTrack?.enabled;

        micBtn.textContent =
            enabled ? "Mic ON" : "Mic OFF";

        micBtn.style.color =
            enabled ? "#43dbbd" : "";

    } catch (error) {
        alert("Microphone error: " + error.message);

    } finally {
        micBusy = false;
        micBtn.disabled = !currentSession;
    }
};

// ==========================================
// UPDATE SESSION DASHBOARD
// ==========================================

function updateSessionUI(data) {
    if (!currentSession) return;

    Object.assign(currentSession, data);

    const isHost = data.role === "host";

    sessionGrid.style.display = "none";

    $("hostControls").hidden = !isHost;

    leaveBtn.hidden = false;

    micBtn.disabled = micBusy;
    cameraBtn.disabled = cameraBusy;

    playAudioBtn.hidden = false;

    $("sessionStatus").textContent =
        "Joined as " + data.role.toUpperCase()
        + (data.locked ? " | LOCKED" : "");

    $("sessionStatus").style.color = "#43dbbd";

    // REC-01.3 Recovery status

    if (!signalingReady &&
        (isHost || ["browser", "jetson"].includes(data.source))) {
        $("sessionStatus").textContent =
            isHost ? "Host signaling — connecting / reconnecting"
                   : "Viewer signaling — connecting / reconnecting";

        $("sessionStatus").style.color = "#f5ba65";

    } else if (!isHost && data.host_online === false) {
        $("sessionStatus").textContent =
            "Host disconnected — waiting for return";

        $("sessionStatus").style.color = "#f5ba65";
    }

    $("sessionCode").textContent =
        data.code || "";

    $("participantCount").textContent =
        "Participants (" + data.participants.length + ")";

    leaveBtn.textContent =
        isHost ? "End Session" : "Leave Session";

    lockBtn.textContent =
        data.locked ? "Unlock Session" : "Lock Session";

    $("participantList").replaceChildren();

    for (const person of data.participants) {
        const row = document.createElement("div");

        row.className = "metric";

        const label = document.createElement("span");

        label.textContent =
            "● " + person.name
            + " (" + person.role + ")";

        row.appendChild(label);

        if (isHost && person.role === "viewer") {
            const removeBtn =
                document.createElement("button");

            removeBtn.textContent = "Remove";
            removeBtn.style.color = "#ff8181";

            removeBtn.onclick = () => {
                if (confirm("Remove " + person.name + "?")) {
                    performAction(
                        "remove",
                        person.id
                    );
                }
            };

            row.appendChild(removeBtn);
        }

        $("participantList").appendChild(row);

        const peer = peers.get(person.id);

        if (peer?.label) {
            peer.label.textContent = person.name;
        }
    }

    const activeIds = new Set(
        data.participants.map(person => person.id)
    );

    for (const id of peers.keys()) {
        if (!activeIds.has(id)) {
            closePeer(id);
        }
    }
}

// ==========================================
// SESSION CONTROLS
// ==========================================

async function performAction(
    action,
    participantId = ""
) {
    if (!currentSession) return;

    const activeSession = currentSession;

    try {
        const data = await sessionAPI(
            "/api/sessions/"
            + activeSession.session_id
            + "/action",

            "POST",

            {
                action: action,
                participant_id: participantId
            }
        );

        if (currentSession !== activeSession) return;

        if (
            action === "end" ||
            action === "leave"
        ) {
            resetSession();
            return;
        }

        if (action === "remove") {
            closePeer(participantId);
        }

        updateSessionUI(data);

    } catch (error) {
        if (currentSession === activeSession) {
            alert(error.message);
        }
    }
}

$("copyCodeBtn").onclick = async () => {
    if (!currentSession) return;

    try {
        await navigator.clipboard.writeText(
            currentSession.code
        );

        alert("Session code copied");

    } catch {
        alert("Session code: " + currentSession.code);
    }
};

$("rotateCodeBtn").onclick = () => {
    performAction("rotate_code");
};

lockBtn.onclick = () => {
    if (!currentSession) return;

    performAction(
        currentSession.locked
            ? "unlock"
            : "lock"
    );
};

leaveBtn.onclick = () => {
    if (!currentSession) return;

    if (currentSession.role === "host") {
        if (confirm("End session for everyone?")) {
            performAction("end");
        }
    } else {
        performAction("leave");
    }
};

// ==========================================
// REC-01.3 — AUTOMATIC HOST RECONNECTION
// ==========================================

function scheduleHostReconnect(session) {
    if (
        currentSession !== session ||
        hostRetryTimer !== null
    ) return;

    const delay = hostRetryDelay;

    hostRetryDelay = Math.min(
        delay * 2,
        15000
    );

    hostRetryTimer = setTimeout(async () => {
        hostRetryTimer = null;

        if (currentSession !== session) return;

        try {
            const response = await fetch(
                "/api/sessions/" + session.session_id,
                {
                    headers: {
                        Authorization:
                            "Bearer " + session.token
                    },
                    cache: "no-store",
                    signal: AbortSignal.timeout(10000)
                }
            );

            if (currentSession !== session) return;

            if (
                response.status === 403 ||
                response.status === 404
            ) {
                resetSession(
                    "Session ended or authorization lost"
                );

                return;
            }

            if (!response.ok) {
                throw new Error("Session check failed");
            }

            connectSignaling();

        } catch (error) {
            if (currentSession !== session) return;

            if (
                error.status === 403 ||
                error.status === 404
            ) {
                resetSession(
                    "Session ended or authorization lost"
                );

            } else {
                scheduleHostReconnect(session);
            }
        }

    }, delay);
}

// ==========================================
// WEBSOCKET SIGNALING
// ==========================================

function connectSignaling() {
    if (!currentSession) return;

    const activeSession = currentSession;

    const protocol =
        location.protocol === "https:"
            ? "wss:"
            : "ws:";

    const connection = new WebSocket(
        protocol + "//" + location.host
        + "/ws/signaling/"
        + activeSession.session_id
    );

    socket = connection;
    signalingReady = false;

    const authTimeout = setTimeout(() => {
        if (
            socket === connection &&
            !signalingReady
        ) {
            connection.close();
        }
    }, 15000);

    let queue = Promise.resolve();

    connection.onopen = () => {
        if (
            currentSession !== activeSession ||
            socket !== connection
        ) {
            connection.close();
            return;
        }

        connection.send(
            JSON.stringify({
                type: "auth",
                token: activeSession.token
            })
        );
    };

    connection.onmessage = event => {
        queue = queue.then(async () => {
            if (
                currentSession !== activeSession ||
                socket !== connection
            ) return;

            const message = JSON.parse(event.data);

            if (message.type === "ready") {
                clearTimeout(authTimeout);

                signalingReady = true;
                hostRetryDelay = 1000;

                updateSessionUI(activeSession);
            }

            await handleSignal(message);

        }).catch(console.error);
    };

    connection.onclose = () => {
        clearTimeout(authTimeout);

        queue = queue.then(() => {
            if (
                currentSession === activeSession &&
                socket === connection
            ) {
                signalingReady = false;

                if (activeSession.role === "host" ||
                    ["browser", "jetson"].includes(activeSession.source)) {
                    socket = null;

                    for (const id of [...peers.keys()]) {
                        closePeer(id);
                    }

                    pendingIce.clear();
                    if (activeSession.role === "viewer") {
                        clearVideo("Reconnecting to original session");
                    }

                    $("sessionStatus").textContent =
                        activeSession.role === "host"
                        ? "Host disconnected — reconnecting"
                        : "Viewer disconnected — reconnecting";

                    $("sessionStatus").style.color =
                        "#f5ba65";

                    scheduleHostReconnect(activeSession);

                } else {
                    resetSession("Connection closed");
                }
            }
        });
    };

    connection.onerror = console.error;
}

function sendSignal(type, target, payload) {
    if (
        !socket ||
        socket.readyState !== WebSocket.OPEN
    ) return;

    socket.send(
        JSON.stringify({
            type,
            target,
            payload
        })
    );
}

// ==========================================
// PARTICIPANT VIDEO TILE
// ==========================================

function createViewerVideo(peerId, track) {
    const peer = peers.get(peerId);

    if (!peer) return;

    if (peer.tile) peer.tile.remove();

    const tile = document.createElement("div");

    tile.style.background = "#080f1c";
    tile.style.border = "1px solid #223249";
    tile.style.borderRadius = "8px";
    tile.style.padding = "10px";

    const remoteVideo = document.createElement("video");

    remoteVideo.autoplay = true;
    remoteVideo.playsInline = true;
    remoteVideo.muted = true;

    remoteVideo.style.width = "100%";
    remoteVideo.style.height = "auto";
    remoteVideo.style.aspectRatio = "4 / 3";
    remoteVideo.style.objectFit = "contain";
    remoteVideo.style.background = "#050a12";
    remoteVideo.style.borderRadius = "6px";

    const label = document.createElement("p");

    const person = currentSession.participants.find(
        person => person.id === peerId
    );

    label.textContent =
        person?.name || "Viewer";

    remoteVideo.srcObject =
        new MediaStream([track]);

    tile.append(remoteVideo, label);

    viewerGrid.appendChild(tile);

    viewerPanel.hidden = false;

    peer.tile = tile;
    peer.label = label;
    peer.remoteVideo = remoteVideo;

    remoteVideo.play().catch(console.error);
}

// ==========================================
// CREATE WEBRTC CONNECTION
// ==========================================

function createPeer(peerId) {
    const activeSession = currentSession;

    const pc = new RTCPeerConnection(
        currentSession.ice_config || { iceServers: [] }
    );

    const peer = {
        pc,
        audio: null,
        audioSender: null,
        videoSender: null,
        remoteVideo: null,
        tile: null,
        label: null
    };

    peers.set(peerId, peer);

    pc.onicecandidate = event => {
        if (
            event.candidate &&
            currentSession === activeSession &&
            peers.get(peerId) === peer
        ) {
            sendSignal(
                "ice_candidate",
                peerId,
                event.candidate.toJSON()
            );
        }
    };

    pc.ontrack = event => {
        if (
            currentSession !== activeSession ||
            peers.get(peerId) !== peer
        ) return;

        const track = event.track;

        if (track.kind === "video") {
            if (activeSession.role === "host") {
                createViewerVideo(peerId, track);

            } else {
                const stream = new MediaStream([track]);

                const displayRemote = () => {
                    if (peers.get(peerId) === peer) {
                        showVideo(stream);

                        setVideoStatus("VIDEO CONNECTED");
                    }
                };

                track.onunmute = displayRemote;

                track.onmute = () => {
                    if (peers.get(peerId) === peer) {
                        clearVideo("Video interrupted");
                    }
                };

                track.onended = () => {
                    if (peers.get(peerId) === peer) {
                        clearVideo("Video disconnected");
                    }
                };

                if (!track.muted) {
                    displayRemote();
                }
            }
        }

        if (track.kind === "audio") {
            const audio = document.createElement("audio");

            audio.autoplay = true;
            audio.hidden = true;

            audio.srcObject =
                new MediaStream([track]);

            document.body.appendChild(audio);

            peer.audio = audio;

            audio.play().catch(() => {
                playAudioBtn.textContent =
                    "Click to Enable Audio";
            });
        }
    };

    pc.onconnectionstatechange = () => {
        if (
            currentSession !== activeSession ||
            peers.get(peerId) !== peer
        ) return;

        console.log(
            "Peer:",
            peerId,
            pc.connectionState
        );

        if (
            activeSession.role === "viewer" &&
            [
                "failed",
                "disconnected",
                "closed"
            ].includes(pc.connectionState)
        ) {
            clearVideo("Connection interrupted");
        }
    };

    return peer;
}

// ==========================================
// HOST CREATES WEBRTC OFFER
// ==========================================

async function createOffer(peerId) {
    if (
        !currentSession ||
        currentSession.role !== "host" ||
        peers.has(peerId)
    ) return;

    const activeSession = currentSession;

    const peer = createPeer(peerId);
    const pc = peer.pc;

    const videoTransceiver = pc.addTransceiver(
        "video",
        { direction: "sendrecv" }
    );

    peer.videoSender = videoTransceiver.sender;

    const audioTransceiver = pc.addTransceiver(
        "audio",
        { direction: "sendrecv" }
    );

    peer.audioSender = audioTransceiver.sender;

    if (cameraTrack) {
        await peer.videoSender.replaceTrack(
            window.smartShieldOutgoingVideoTrack()
        );
    }

    if (microphoneTrack) {
        await peer.audioSender.replaceTrack(
            microphoneTrack
        );
    }

    const offer = await pc.createOffer();

    await pc.setLocalDescription(offer);

    if (
        currentSession === activeSession &&
        peers.get(peerId) === peer
    ) {
        sendSignal(
            "offer",
            peerId,
            pc.localDescription.toJSON()
        );
    }
}

// ==========================================
// VIEWER RECEIVES WEBRTC OFFER
// ==========================================

async function receiveOffer(peerId, offer) {
    if (
        !currentSession ||
        currentSession.role !== "viewer"
    ) return;

    const activeSession = currentSession;

    if (peers.has(peerId)) {
        closePeer(peerId);
    }

    const peer = createPeer(peerId);
    const pc = peer.pc;

    await pc.setRemoteDescription(offer);

    for (const transceiver of pc.getTransceivers()) {
        transceiver.direction = "sendrecv";

        if (
            transceiver.receiver.track.kind === "video"
        ) {
            peer.videoSender = transceiver.sender;

            if (cameraTrack) {
                await peer.videoSender.replaceTrack(
                    window.smartShieldOutgoingVideoTrack()
                );
            }
        }

        if (
            transceiver.receiver.track.kind === "audio"
        ) {
            peer.audioSender = transceiver.sender;

            if (microphoneTrack) {
                await peer.audioSender.replaceTrack(
                    microphoneTrack
                );
            }
        }
    }

    await flushIce(peerId);

    const answer = await pc.createAnswer();

    await pc.setLocalDescription(answer);

    if (
        currentSession === activeSession &&
        peers.get(peerId) === peer
    ) {
        sendSignal(
            "answer",
            peerId,
            pc.localDescription.toJSON()
        );
    }
}

// ==========================================
// ICE CANDIDATES
// ==========================================

async function receiveIce(peerId, candidate) {
    const peer = peers.get(peerId);

    if (
        !peer ||
        !peer.pc.remoteDescription
    ) {
        if (!pendingIce.has(peerId)) {
            pendingIce.set(peerId, []);
        }

        pendingIce.get(peerId).push(candidate);

        return;
    }

    await peer.pc.addIceCandidate(candidate);
}

async function flushIce(peerId) {
    const peer = peers.get(peerId);

    if (!peer) return;

    const candidates =
        pendingIce.get(peerId) || [];

    pendingIce.delete(peerId);

    for (const candidate of candidates) {
        await peer.pc.addIceCandidate(candidate);
    }
}

// ==========================================
// HANDLE SIGNALING
// ==========================================

async function handleSignal(message) {
    if (!currentSession) return;

    switch (message.type) {
        case "ready":
            if (currentSession.role === "host") {
                for (const id of message.viewers) {
                    await createOffer(id);
                }
            }
            break;

        case "peer_joined":
            await createOffer(message.peer_id);
            break;

        case "offer":
            await receiveOffer(
                message.sender,
                message.payload
            );
            break;

        case "answer": {
            const peer = peers.get(message.sender);

            if (peer) {
                await peer.pc.setRemoteDescription(
                    message.payload
                );

                await flushIce(message.sender);
            }

            break;
        }

        case "ice_candidate":
            await receiveIce(
                message.sender,
                message.payload
            );
            break;

        case "peer_left":
            closePeer(message.peer_id);
            break;

        case "removed":
            resetSession("Removed by host");

            alert("You have been removed by the host.");
            break;

        case "session_ended":
            resetSession("Session ended");
            break;

        case "left":
            resetSession();
            break;
    }
}

// ==========================================
// CLOSE INDIVIDUAL PARTICIPANT
// ==========================================

function closePeer(peerId) {
    const peer = peers.get(peerId);

    peers.delete(peerId);
    pendingIce.delete(peerId);

    if (!peer) return;

    peer.pc.close();

    if (peer.audio) {
        peer.audio.pause();
        peer.audio.srcObject = null;
        peer.audio.remove();
    }

    if (peer.remoteVideo) {
        peer.remoteVideo.srcObject = null;
    }

    if (peer.tile) {
        peer.tile.remove();
    }

    viewerPanel.hidden =
        viewerGrid.children.length === 0;

    if (
        currentSession?.role === "viewer" &&
        peers.size === 0
    ) {
        clearVideo();
    }
}

// ==========================================
// RESET SESSION
// ==========================================

function resetSession(
    message = "No active session"
) {
    // REC-01.3 — Cancel automatic recovery

    clearTimeout(hostRetryTimer);

    hostRetryTimer = null;
    hostRetryDelay = 1000;
    signalingReady = false;

    currentSession = null;

    const oldSocket = socket;

    socket = null;

    if (oldSocket) oldSocket.close();

    for (const id of [...peers.keys()]) {
        closePeer(id);
    }

    pendingIce.clear();

    if (cameraTrack) {
        cameraTrack.stop();
        cameraTrack = null;
    }

    if (microphoneTrack) {
        microphoneTrack.stop();
        microphoneTrack = null;
    }

    selfPreview.srcObject = null;
    selfPreview.style.display = "none";

    viewerGrid.replaceChildren();
    viewerPanel.hidden = true;

    clearVideo();

    sessionGrid.style.display = "";

    $("hostControls").hidden = true;

    leaveBtn.hidden = true;

    $("sessionCode").textContent = "";

    $("participantCount").textContent =
        "Participants (0)";

    $("participantList").replaceChildren();

    $("sessionStatus").textContent = message;

    $("sessionStatus").style.color = "#8da2ba";

    micBtn.textContent = "Mic OFF";
    micBtn.style.color = "";
    micBtn.disabled = true;

    cameraBtn.textContent = "Camera OFF";
    cameraBtn.style.color = "";
    cameraBtn.disabled = true;

    playAudioBtn.hidden = true;

    playAudioBtn.textContent =
        "Enable Received Audio";
}

// ==========================================
// REFRESH PARTICIPANT LIST
// ==========================================

async function refreshSession() {
    if (!currentSession || isRefreshing) return;

    const activeSession = currentSession;

    isRefreshing = true;

    try {
        const data = await sessionAPI(
            "/api/sessions/"
            + activeSession.session_id
        );

        if (currentSession === activeSession) {
            updateSessionUI(data);
        }

    } catch (error) {
        if (currentSession !== activeSession) return;

        if (error.status === 403) {
            resetSession("Removed from session");

            alert("You have been removed by the host.");

        } else if (error.status === 404) {
            resetSession("Session ended");

        } else {
            $("sessionStatus").textContent =
                "Session connection interrupted";

            $("sessionStatus").style.color =
                "#ff8181";
        }

    } finally {
        isRefreshing = false;
    }
}

setInterval(refreshSession, 1500);

// END OF APP.JS
// SMARTCARE SHIELD — REC-01.3

// ==========================================
// REC-01.5 — BROWSER HOST RECOVERY
// ==========================================

(() => {

    // ENABLE HOST RECOVERY BUTTON

    const rememberBtn =
        document.createElement("button");

    rememberBtn.type = "button";

    rememberBtn.textContent =
        "Enable Host Session Recovery";

    $("hostControls").appendChild(rememberBtn);


    // RESUME HOST SESSION BUTTON

    const resumeBtn =
        document.createElement("button");

    resumeBtn.type = "button";

    resumeBtn.textContent =
        "Resume Saved Host Session";

    startBtn.after(resumeBtn);


    // SAVE HOST RECOVERY CREDENTIAL

    rememberBtn.onclick = async () => {

        const session = currentSession;

        if (
            !session ||
            session.role !== "host" ||
            session.source === "jetson"
        ) return;

        if (!confirm(
            "Allow host recovery on this trusted browser " +
            "for 24 hours? Anyone with access to this " +
            "browser profile could resume the session."
        )) return;

        rememberBtn.disabled = true;

        try {

            await sessionAPI(

                "/api/host-recovery/enable?session_id=" +
                encodeURIComponent(session.session_id),

                "POST"

            );

            if (currentSession === session) {

                alert(
                    "Host recovery enabled for 24 hours."
                );

            }

        } catch (error) {

            alert(error.message);

        } finally {

            rememberBtn.disabled = false;

        }

    };


    // RECOVER ORIGINAL HOST SESSION

    resumeBtn.onclick = async () => {

        if (
            currentSession ||
            startBtn.disabled ||
            joinBtn.disabled
        ) return;

        startBtn.disabled = true;
        joinBtn.disabled = true;
        resumeBtn.disabled = true;

        let restored = null;

        try {

            restored = await sessionAPI(

                "/api/host-recovery/resume",

                "POST"

            );

            currentSession = restored;

            updateSessionUI(restored);

            updateCameraPreview();

            connectSignaling();

            alert(
                "Original session restored. " +
                "Turn Camera ON when ready."
            );

        } catch (error) {

            if (
                restored &&
                currentSession === restored
            ) {

                resetSession(
                    "Recovery interrupted. Please retry."
                );

            }

            alert(error.message);

        } finally {

            startBtn.disabled = false;
            joinBtn.disabled = false;
            resumeBtn.disabled = false;

        }

    };

})();
