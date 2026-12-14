
// ==========================================
// SMARTCARE SHIELD
// EDGE DEVICE INTEGRATION LAB
// ==========================================

(() => {

    let activeSession = null;
    let edgeToken = null;

    let busy = false;
    let polling = false;


    // ======================================
    // CREATE INTEGRATION PANEL
    // ======================================

    const panel = document.createElement("div");

    panel.style.cssText = `
        background:#080f1c;
        border:1px solid #223249;
        border-radius:8px;
        padding:15px;
        margin:15px 0;
        display:none;
    `;

    panel.innerHTML = `
        <h3>Jetson Integration Lab</h3>

        <p style="color:#e9b86a">
            SIMULATED DEVICE - NO HARDWARE
        </p>

        <p id="edgeStatus">
            Device not paired
        </p>

        <div class="metric">
            <span>Protocol Version</span>
            <strong>1</strong>
        </div>

        <div class="metric">
            <span>Device Connection</span>
            <strong id="edgeConnection">
                OFFLINE
            </strong>
        </div>

        <div class="metric">
            <span>Current ROI Revision</span>
            <strong id="edgeRevision">-</strong>
        </div>

        <div class="metric">
            <span>Acknowledged Revision</span>
            <strong id="edgeAck">-</strong>
        </div>

        <div class="metric">
            <span>ROI Synchronization</span>
            <strong id="edgeSync">-</strong>
        </div>

        <div style="
            display:flex;
            flex-wrap:wrap;
            gap:8px;
            margin-top:15px;
        ">

            <button id="edgePair">
                Pair Virtual Jetson
            </button>

            <button id="edgeCopySession" disabled>
                Copy Session ID
            </button>

            <button id="edgeCopyToken" disabled>
                Copy Edge Token
            </button>

        </div>

        <p style="
            font-size:12px;
            color:#8da2ba;
        ">
            Pairing again invalidates the previous
            device token. Keep this token private.
            Acknowledgements confirm receipt only,
            not successful tracking or compression.
        </p>
    `;

    $("hostControls").after(panel);


    // ======================================
    // API PATH
    // ======================================

    function path(session, endpoint) {

        return "/api/sessions/"

            + session.session_id

            + "/edge/"

            + endpoint;

    }


    // ======================================
    // RESET DEVICE DISPLAY
    // ======================================

    function reset() {

        edgeToken = null;

        $("edgeStatus").textContent =
            "Device not paired";

        $("edgeConnection").textContent =
            "OFFLINE";

        $("edgeConnection").style.color =
            "#ff8181";

        $("edgeRevision").textContent = "-";

        $("edgeAck").textContent = "-";

        $("edgeSync").textContent = "-";

        $("edgeCopySession").disabled = true;

        $("edgeCopyToken").disabled = true;

        $("edgePair").textContent =
            "Pair Virtual Jetson";

    }


    // ======================================
    // CHECK CURRENT HOST SESSION
    // ======================================

    function syncSession() {

        const host =

            currentSession?.role === "host"

                ? currentSession

                : null;

        if (activeSession !== host) {

            activeSession = host;

            reset();

        }

        panel.style.display = host
            ? "block"
            : "none";

        $("edgePair").disabled =
            !host || busy;

        return host;

    }


    // ======================================
    // PAIR DEVICE
    // ======================================

    $("edgePair").onclick = async () => {

        const session = syncSession();

        if (!session || busy) return;

        if (
            edgeToken
            && !confirm(
                "Replace the existing device token?"
            )
        ) return;

        busy = true;

        $("edgePair").disabled = true;

        try {

            const data = await sessionAPI(

                path(session, "pair"),

                "POST"

            );

            if (currentSession !== session) return;

            edgeToken = data.edge_token;

            $("edgeCopySession").disabled = false;

            $("edgeCopyToken").disabled = false;

            $("edgePair").textContent =
                "Pair Again";

            $("edgeStatus").textContent =
                "Paired - waiting for simulator";

            $("edgeConnection").textContent =
                "OFFLINE";

            $("edgeAck").textContent = "-";

            $("edgeSync").textContent =
                "Waiting";

        } catch (error) {

            if (currentSession === session) {

                $("edgeStatus").textContent =
                    "Pairing failed: " + error.message;

            }

        } finally {

            busy = false;

            syncSession();

            refresh();

        }

    };


    // ======================================
    // COPY DEVICE CREDENTIALS
    // ======================================

    async function copy(value, label) {

        try {

            await navigator.clipboard.writeText(
                value
            );

            alert(label + " copied");

        } catch {

            prompt("Copy " + label, value);

        }

    }

    $("edgeCopySession").onclick = () => {

        if (activeSession && edgeToken) {

            copy(
                activeSession.session_id,
                "Session ID"
            );

        }

    };

    $("edgeCopyToken").onclick = () => {

        if (activeSession && edgeToken) {

            copy(
                edgeToken,
                "Edge Device Token"
            );

        }

    };


    // ======================================
    // REFRESH DEVICE STATUS
    // ======================================

    async function refresh() {

        const session = syncSession();

        if (!session || busy || polling) return;

        polling = true;

        try {

            const data = await sessionAPI(

                path(session, "status")

            );

            if (
                currentSession !== session
                || busy
            ) return;

            $("edgeConnection").textContent =

                data.online

                    ? "ONLINE"

                    : "OFFLINE";

            $("edgeConnection").style.color =

                data.online

                    ? "#43dbbd"

                    : "#ff8181";

            $("edgeRevision").textContent =
                data.current_revision;

            $("edgeAck").textContent =
                data.ack_revision ?? "-";

            $("edgeStatus").textContent =

                data.online

                    ? "Virtual Jetson connected"

                    : data.paired

                        ? "Waiting for device heartbeat"

                        : "Device not paired";

            const synchronized =

                data.online

                && data.ack_revision
                    === data.current_revision;

            $("edgeSync").textContent =

                synchronized

                    ? "SYNCHRONIZED"

                    : data.online

                        ? "UPDATING"

                        : "WAITING";

            $("edgeSync").style.color =

                synchronized

                    ? "#43dbbd"

                    : "#e9b86a";

        } catch (error) {

            if (currentSession === session) {

                $("edgeStatus").textContent =
                    "Status unavailable: "
                    + error.message;

                $("edgeConnection").textContent =
                    "UNKNOWN";

                $("edgeConnection").style.color =
                    "#e9b86a";

                $("edgeSync").textContent =
                    "UNKNOWN";

            }

        } finally {

            polling = false;

        }

    }


    // ======================================
    // START MONITORING
    // ======================================

    setInterval(refresh, 1000);

    reset();

    syncSession();

})();
