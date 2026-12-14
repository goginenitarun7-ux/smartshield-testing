
// ==========================================
// SMARTCARE SHIELD
// PERSISTENT RESEARCH HISTORY
// ==========================================

(() => {

    const API = "/api/history";

    const KEY_NAME =
        "smartshield_history_access_v1";

    const BATCH_SIZE = 100;
    const SAVE_INTERVAL = 3000;
    const PAGE_SIZE = 20;

    const jobs = new Map();

    let latestJob = null;
    let saving = false;

    let pageOffset = 0;
    let listRequest = 0;
    let detailRequest = 0;

    const researchPanel =
        $("researchStatus").closest(".panel");


    // ======================================
    // DATABASE SAVE STATUS
    // ======================================

    const savePanel = document.createElement("div");

    savePanel.style.cssText = `
        background:#080f1c;
        padding:15px;
        margin-top:20px;
        border:1px solid #223249;
        border-radius:8px;
    `;

    savePanel.innerHTML = `
        <h4>Persistent Database Storage</h4>

        <p id="databaseSaveStatus">
            Ready to save experiments
        </p>

        <div class="metric">
            <span>Saved Measurement Rows</span>
            <strong id="databaseSavedRows">0</strong>
        </div>

        <div class="metric">
            <span>Saved Recovery Events</span>
            <strong id="databaseSavedEvents">0</strong>
        </div>

        <div class="metric">
            <span>Pending Records - All Experiments</span>
            <strong id="databasePending">0</strong>
        </div>

        <button id="databaseRetry">
            Retry / Sync Now
        </button>
    `;

    researchPanel.appendChild(savePanel);


    // ======================================
    // SESSION HISTORY DASHBOARD
    // ======================================

    const panel = document.createElement("section");

    panel.className = "panel";
    panel.style.marginTop = "20px";

    panel.innerHTML = `
        <h3>Session History</h3>

        <p id="historyStatus">
            Connecting to database...
        </p>

        <div class="metric">
            <span>Saved Experiments</span>
            <strong id="historyCount">0</strong>
        </div>

        <button id="historyRefresh">
            Refresh History
        </button>

        <div id="historyList"
            style="margin-top:20px">
        </div>

        <div style="
            display:flex;
            align-items:center;
            flex-wrap:wrap;
            gap:10px;
            margin:15px 0;
        ">

            <button id="historyPrevious">
                Previous
            </button>

            <span id="historyPage">-</span>

            <button id="historyNext">
                Next
            </button>

        </div>

        <div id="historyDetails"
            style="margin-top:20px">
        </div>

        <p style="
            color:#8da2ba;
            font-size:12px;
        ">
            History is associated with this browser
            profile and website address. Clearing
            site data may remove your access key.
            No media recordings are stored here.
        </p>
    `;

    researchPanel.after(panel);


    // ======================================
    // LOCAL HISTORY ACCESS KEY
    // ======================================

    async function getHistoryKey() {

        function readOrCreate() {

            let key = localStorage.getItem(KEY_NAME);

            if (key !== null) {

                if (!/^[a-f0-9]{64}$/i.test(key)) {

                    throw new Error(
                        "Invalid stored history key"
                    );

                }

                return key;

            }

            const bytes = crypto.getRandomValues(
                new Uint8Array(32)
            );

            key = Array.from(bytes)
                .map(value =>
                    value.toString(16).padStart(2, "0")
                )
                .join("");

            localStorage.setItem(KEY_NAME, key);

            return key;

        }

        // Prevent two tabs from generating
        // different initial keys simultaneously.

        if (navigator.locks?.request) {

            return navigator.locks.request(
                KEY_NAME,
                readOrCreate
            );

        }

        return readOrCreate();

    }


    // ======================================
    // AUTHORIZED DATABASE REQUESTS
    // ======================================

    async function request(
        path,
        method = "GET",
        body = null,
        token = null,
        suppliedKey = null
    ) {

        const key = suppliedKey
            || await getHistoryKey();

        const headers = {

            "X-History-Key": key,

            "Content-Type": "application/json"

        };

        if (token) {

            headers.Authorization =
                "Bearer " + token;

        }

        const options = {

            method,
            headers,

            cache: "no-store",

            signal: AbortSignal.timeout(10000)

        };

        if (body !== null) {

            options.body = JSON.stringify(body);

        }

        const response = await fetch(
            API + path,
            options
        );

        const data = await response.json();

        if (!response.ok) {

            throw new Error(
                typeof data.detail === "string"

                    ? data.detail

                    : "HTTP " + response.status
            );

        }

        return data;

    }


    // ======================================
    // REGISTER RESEARCH EXPERIMENT
    // ======================================

    window.smartShieldHistoryAttach = function(
        experiment,
        measurements,
        events
    ) {

        if (jobs.has(experiment.id)) return;

        const job = {

            id: experiment.id,

            label: experiment.label,

            sessionId:
                experiment.session.session_id,

            token:
                experiment.session.token,

            key: null,

            measurements,
            events,

            measurementIndex: 0,
            eventIndex: 0,

            registered: false,
            finished: false,

            error: ""

        };

        jobs.set(job.id, job);

        latestJob = job;

        updateSaveStatus();

        syncPending();

    };


    // ======================================
    // FINISH EXPERIMENT
    // ======================================

    window.smartShieldHistoryFinish = function(id) {

        const job = jobs.get(id);

        if (job) {

            job.finished = true;

        }

        updateSaveStatus();

        syncPending();

    };


    // ======================================
    // UPLOAD ONE BATCH
    // ======================================

    async function uploadBatch(job, kind) {

        const isMeasurement =
            kind === "measurements";

        const rows = isMeasurement

            ? job.measurements

            : job.events;

        const indexField = isMeasurement

            ? "measurementIndex"

            : "eventIndex";

        const start = job[indexField];

        const batch = rows.slice(
            start,
            start + BATCH_SIZE
        );

        if (!batch.length) return;

        const result = await request(

            "/experiments/" + job.id + "/records",

            "POST",

            {

                kind,

                start_index: start,

                rows: batch

            },

            null,

            job.key

        );

        const expected = start + batch.length;

        if (result.next_index !== expected) {

            throw new Error(
                "Unexpected database acknowledgement"
            );

        }

        // Advance only after server confirms
        // that the batch was saved.

        job[indexField] = expected;

    }


    // ======================================
    // CHECK UNSAVED RECORDS
    // ======================================

    function pendingCount(job) {

        return (

            job.measurements.length
            - job.measurementIndex

            + job.events.length
            - job.eventIndex

        );

    }


    // ======================================
    // AUTOMATIC SAVE LOOP
    // ======================================

    async function syncPending() {

        if (saving || !jobs.size) return;

        saving = true;

        updateSaveStatus();

        let databaseChanged = false;

        try {

            for (const job of [...jobs.values()]) {

                try {

                    if (!job.key) {

                        job.key = await getHistoryKey();

                    }

                    // Registration requires an
                    // authorized active session.

                    if (!job.registered) {

                        await request(

                            "/experiments",

                            "POST",

                            {

                                experiment_id: job.id,

                                session_id: job.sessionId,

                                label: job.label

                            },

                            job.token,

                            job.key

                        );

                        job.registered = true;

                        // No longer need the live
                        // session credential.

                        job.token = null;

                        databaseChanged = true;

                    }

                    const before = pendingCount(job);

                    await uploadBatch(
                        job,
                        "measurements"
                    );

                    await uploadBatch(
                        job,
                        "events"
                    );

                    if (pendingCount(job) < before) {

                        databaseChanged = true;

                    }

                    job.error = "";

                    if (
                        job.finished
                        && pendingCount(job) === 0
                    ) {

                        jobs.delete(job.id);

                    }

                } catch (error) {

                    // Keep pending rows in memory
                    // for the next retry.

                    job.error = error.message;

                    console.warn(
                        "History save:",
                        error.message
                    );

                }

            }

        } finally {

            saving = false;

            updateSaveStatus();

            if (
                databaseChanged
                && !panel.classList.contains(
                    "ss-nav-hidden"
                )
            ) {

                refreshHistory();

            }

        }

    }


    // ======================================
    // UPDATE SAVE INDICATORS
    // ======================================

    function updateSaveStatus() {

        const pending = [...jobs.values()]
            .reduce(
                (sum, job) => sum + pendingCount(job),
                0
            );

        $("databaseSavedRows").textContent =
            latestJob?.measurementIndex || 0;

        $("databaseSavedEvents").textContent =
            latestJob?.eventIndex || 0;

        $("databasePending").textContent =
            pending;

        const failed = [...jobs.values()]
            .find(job => job.error);

        let message = "Ready to save experiments";

        let color = "#43dbbd";

        if (failed) {

            message =
                "Save pending - " + failed.error;

            color = "#ff8181";

        } else if (saving) {

            message = "Saving to SQLite...";

            color = "#e9b86a";

        } else if (pending > 0) {

            message =
                pending + " records awaiting upload";

            color = "#e9b86a";

        } else if (latestJob?.registered) {

            message =
                "All collected records saved to SQLite";

        } else if (latestJob) {

            message =
                "Waiting for experiment registration";

            color = "#e9b86a";

        }

        $("databaseSaveStatus").textContent =
            message;

        $("databaseSaveStatus").style.color =
            color;

    }


    // ======================================
    // UI HELPERS
    // ======================================

    function makeElement(tag, text, className) {

        const element =
            document.createElement(tag);

        if (text !== undefined) {

            element.textContent = text;

        }

        if (className) {

            element.className = className;

        }

        return element;

    }

    function makeButton(label, action) {

        const button = makeElement(
            "button",
            label
        );

        button.type = "button";

        button.onclick = async () => {

            button.disabled = true;

            try {

                await action();

            } catch (error) {

                alert(error.message);

            } finally {

                button.disabled = false;

            }

        };

        return button;

    }

    function card() {

        const element =
            document.createElement("div");

        element.style.cssText = `
            background:#080f1c;
            border:1px solid #223249;
            border-radius:8px;
            padding:15px;
            margin-bottom:12px;
        `;

        return element;

    }

    function metric(label, value) {

        const row = makeElement(
            "div",
            undefined,
            "metric"
        );

        row.append(

            makeElement("span", label),

            makeElement("strong", value)

        );

        return row;

    }

    function actions() {

        const row = document.createElement("div");

        row.style.cssText = `
            display:flex;
            flex-wrap:wrap;
            gap:8px;
            margin-top:12px;
        `;

        return row;

    }


    // ======================================
    // LOAD EXPERIMENT HISTORY
    // ======================================

    async function refreshHistory() {

        const requestId = ++listRequest;

        $("historyStatus").textContent =
            "Loading saved experiments...";

        $("historyPrevious").disabled = true;
        $("historyNext").disabled = true;

        try {

            const result = await request(

                "/experiments?limit=" + PAGE_SIZE

                + "&offset=" + pageOffset

            );

            if (requestId !== listRequest) return;

            $("historyCount").textContent =
                result.total;

            $("historyStatus").textContent =
                "SQLite database connected";

            $("historyStatus").style.color =
                "#43dbbd";

            if (
                pageOffset >= result.total
                && pageOffset > 0
            ) {

                pageOffset = Math.max(
                    0,
                    pageOffset - PAGE_SIZE
                );

                return refreshHistory();

            }

            renderExperiments(result.experiments);

            $("historyPage").textContent =

                result.total

                    ? (pageOffset + 1)
                        + " - "
                        + Math.min(
                            pageOffset + PAGE_SIZE,
                            result.total
                        )
                        + " of "
                        + result.total

                    : "No saved experiments";

            $("historyPrevious").disabled =
                pageOffset === 0;

            $("historyNext").disabled =
                pageOffset + PAGE_SIZE
                    >= result.total;

        } catch (error) {

            if (requestId !== listRequest) return;

            $("historyStatus").textContent =
                "Database history unavailable - "
                + error.message;

            $("historyStatus").style.color =
                "#ff8181";

        }

    }


    // ======================================
    // DISPLAY SAVED EXPERIMENTS
    // ======================================

    function renderExperiments(experiments) {

        const list = $("historyList");

        list.replaceChildren();

        if (!experiments.length) {

            list.textContent =
                "No experiments saved yet.";

            return;

        }

        for (const experiment of experiments) {

            const item = card();

            item.append(

                makeElement(
                    "h3",
                    experiment.label
                ),

                metric(
                    "Role",
                    experiment.role.toUpperCase()
                ),

                metric(
                    "Created",
                    new Date(
                        experiment.created_at
                    ).toLocaleString()
                ),

                metric(
                    "Measurement Rows",
                    experiment.measurement_count
                ),

                metric(
                    "Recovery Events",
                    experiment.event_count
                )

            );

            const buttons = actions();

            buttons.append(

                makeButton(
                    "View Details",
                    () => viewExperiment(experiment)
                ),

                makeButton(
                    "Delete",
                    () => deleteExperiment(experiment)
                )

            );

            item.appendChild(buttons);

            list.appendChild(item);

        }

    }


    // ======================================
    // RETRIEVE COMPLETE SAVED RECORDS
    // ======================================

    async function fetchRecords(id, kind) {

        let rows = [];

        let total = null;

        while (total === null || rows.length < total) {

            const result = await request(

                "/experiments/" + id

                + "/records?kind=" + kind

                + "&offset=" + rows.length

                + "&limit=1000"

            );

            if (total === null) {

                total = result.total;

            }

            if (!result.records.length) {

                break;

            }

            rows.push(...result.records);

        }

        if (rows.length < total) {

            throw new Error(
                "Saved records changed during retrieval"
            );

        }

        return rows.slice(0, total);

    }


    // ======================================
    // CALCULATE HISTORICAL STATISTICS
    // ======================================

    function average(rows, key) {

        const values = rows

            .map(row => row[key])

            .filter(value =>
                typeof value === "number"
                && Number.isFinite(value)
            );

        if (!values.length) return null;

        return values.reduce(
            (sum, value) => sum + value,
            0
        ) / values.length;

    }

    function format(value, unit = "", digits = 3) {

        return value === null

            ? "Unavailable"

            : value.toFixed(digits) + unit;

    }


    // ======================================
    // COMPRESSION PROFILE COMPARISON
    // ======================================

    function profileComparison(rows) {

        const result = card();

        result.appendChild(

            makeElement(
                "h3",
                "Compression Profile Comparison"
            )

        );

        const groups = new Map();

        for (const row of rows) {

            const profile =
                row.adaptive_profile || "Not recorded";

            if (!groups.has(profile)) {

                groups.set(profile, []);

            }

            groups.get(profile).push(row);

        }

        for (const [profile, samples] of groups) {

            result.append(

                makeElement("h4", profile),

                metric(
                    "Samples",
                    samples.length
                ),

                metric(
                    "Average Video Bitrate",
                    format(
                        average(
                            samples,
                            "video_rtp_payload_mbps"
                        ),
                        " Mbps"
                    )
                ),

                metric(
                    "Average Video FPS",
                    format(
                        average(samples, "video_fps"),
                        " FPS",
                        2
                    )
                ),

                metric(
                    "Average ROI Coverage",
                    format(
                        average(
                            samples,
                            "combined_roi_area_pct"
                        ),
                        "%"
                    )
                )

            );

        }

        result.appendChild(

            makeElement(
                "p",
                "Sample-weighted averages. Host profiles "
                + "are recorded locally; viewer profiles "
                + "may be unavailable."
            )

        );

        return result;

    }


    // ======================================
    // HISTORICAL VIDEO BITRATE GRAPH
    // ======================================

    function bitrateGraph(rows) {

        const result = card();

        result.appendChild(

            makeElement(
                "h3",
                "Historical Video Bitrate"
            )

        );

        // Display one peer at a time to avoid
        // mixing separate RTP streams.

        const aliases = [...new Set(

            rows.map(row => row.peer_alias)
                .filter(Boolean)

        )];

        if (!aliases.length) {

            result.appendChild(
                makeElement("p", "No peer data.")
            );

            return result;

        }

        const select =
            document.createElement("select");

        select.style.cssText = `
            padding:8px;
            background:#101c2e;
            color:white;
            border:1px solid #223249;
            border-radius:6px;
        `;

        for (const alias of aliases) {

            const option =
                makeElement("option", alias);

            option.value = alias;

            select.appendChild(option);

        }

        const graph = document.createElement("div");

        graph.style.marginTop = "15px";

        result.append(select, graph);

        function draw() {

            graph.replaceChildren();

            const samples = rows

                .filter(row =>
                    row.peer_alias === select.value

                    && Number.isFinite(
                        row.elapsed_seconds
                    )
                )

                .sort((a, b) =>
                    a.elapsed_seconds
                    - b.elapsed_seconds
                );

            const values = samples

                .map(row =>
                    row.video_rtp_payload_mbps
                )

                .filter(Number.isFinite);

            if (!values.length) {

                graph.textContent =
                    "Bitrate measurements unavailable.";

                return;

            }

            const maxY = Math.max(
                0.1,
                ...values
            );

            const minX =
                samples[0].elapsed_seconds;

            const maxX =
                samples.at(-1).elapsed_seconds;

            const spanX = Math.max(
                1,
                maxX - minX
            );

            const NS =
                "http://www.w3.org/2000/svg";

            const svg = document.createElementNS(
                NS,
                "svg"
            );

            svg.setAttribute(
                "viewBox",
                "0 0 800 240"
            );

            svg.style.width = "100%";
            svg.style.maxWidth = "1000px";

            function node(tag, attrs, text) {

                const item =
                    document.createElementNS(NS, tag);

                for (const [key, value] of

                    Object.entries(attrs)

                ) {

                    item.setAttribute(key, value);

                }

                if (text !== undefined) {

                    item.textContent = text;

                }

                svg.appendChild(item);

            }

            for (let i = 0; i <= 4; i++) {

                const y = 20 + i * 45;

                node("line", {

                    x1: 65,
                    y1: y,
                    x2: 780,
                    y2: y,
                    stroke: "#223249"

                });

                node("text", {

                    x: 55,
                    y: y + 4,
                    fill: "#8da2ba",
                    "font-size": 11,
                    "text-anchor": "end"

                }, (maxY * (1 - i / 4)).toFixed(2));

            }

            let path = "";

            let previousValid = false;

            for (const sample of samples) {

                const value =
                    sample.video_rtp_payload_mbps;

                if (!Number.isFinite(value)) {

                    previousValid = false;

                    continue;

                }

                const x = 65 + 715 *

                    (sample.elapsed_seconds - minX)

                    / spanX;

                const y = 200 - 180 *

                    value / maxY;

                path +=

                    (previousValid ? " L" : " M")

                    + x.toFixed(2)

                    + " "

                    + y.toFixed(2);

                previousValid = true;

            }

            node("path", {

                d: path,

                fill: "none",

                stroke: "#43dbbd",

                "stroke-width": 2

            });

            node("text", {

                x: 65,
                y: 225,
                fill: "#8da2ba",
                "font-size": 12

            }, minX.toFixed(1) + " s");

            node("text", {

                x: 780,
                y: 225,
                fill: "#8da2ba",
                "font-size": 12,
                "text-anchor": "end"

            }, maxX.toFixed(1) + " s");

            graph.append(

                makeElement(
                    "p",
                    "Video RTP payload bitrate (Mbps)"
                ),

                svg

            );

        }

        select.onchange = draw;

        draw();

        return result;

    }


    // ======================================
    // VIEW EXPERIMENT DETAILS
    // ======================================

    async function viewExperiment(experiment) {

        const requestId = ++detailRequest;

        const target = $("historyDetails");

        target.textContent =
            "Loading experiment records...";

        try {

            const [rows, events] = await Promise.all([

                fetchRecords(
                    experiment.id,
                    "measurements"
                ),

                fetchRecords(
                    experiment.id,
                    "events"
                )

            ]);

            if (requestId !== detailRequest) return;

            target.replaceChildren();

            const summary = card();

            summary.append(

                makeElement("h3", experiment.label),

                metric("Role", experiment.role),

                metric("Measurements", rows.length),

                metric("Recovery Events", events.length)

            );

            const fields = [

                [
                    "Average Video FPS",
                    "video_fps",
                    " FPS"
                ],

                [
                    "Average Video Bitrate",
                    "video_rtp_payload_mbps",
                    " Mbps"
                ],

                [
                    "Average RTT",
                    "rtt_ms",
                    " ms"
                ],

                [
                    "Average Jitter",
                    "jitter_ms",
                    " ms"
                ],

                [
                    "Average Packet Loss",
                    "packet_loss_pct",
                    "%"
                ],

                [
                    "Average Encryption Time",
                    "encrypt_average_ms",
                    " ms"
                ],

                [
                    "Average Decryption Time",
                    "decrypt_average_ms",
                    " ms"
                ],

                [
                    "Average AI Inference Time",
                    "ai_inference_ms",
                    " ms"
                ]

            ];

            for (const [label, key, unit] of fields) {

                summary.appendChild(

                    metric(
                        label,
                        format(average(rows, key), unit)
                    )

                );

            }

            const buttons = actions();

            buttons.append(

                makeButton(
                    "Export Measurements CSV",

                    () => exportCSV(
                        rows,
                        experiment,
                        "measurements"
                    )
                ),

                makeButton(
                    "Export Recovery Events CSV",

                    () => exportCSV(
                        events,
                        experiment,
                        "events"
                    )
                )

            );

            summary.appendChild(buttons);

            target.append(

                summary,

                profileComparison(rows),

                bitrateGraph(rows)

            );


            // ==================================
            // HISTORICAL RECOVERY EVENTS
            // ==================================

            const eventPanel = card();

            eventPanel.appendChild(

                makeElement(
                    "h3",
                    "Recovery Event History"
                )

            );

            if (!events.length) {

                eventPanel.appendChild(

                    makeElement(
                        "p",
                        "No recorded events."
                    )

                );

            }

            for (const event of events.slice(-50)) {

                const elapsed =
                    event.elapsed_seconds ?? "-";

                const trigger =
                    event.recovery_trigger || "";

                const attempt =
                    event.attempt_number != null

                        ? " | Attempt "
                            + event.attempt_number

                        : "";

                eventPanel.appendChild(

                    metric(

                        elapsed + " s",

                        event.event_type

                        + (trigger ? " | " + trigger : "")

                        + attempt

                    )

                );

            }

            if (events.length > 50) {

                eventPanel.appendChild(

                    makeElement(
                        "p",
                        "Showing the latest 50 events. "
                        + "Export CSV for the complete log."
                    )

                );

            }

            target.appendChild(eventPanel);

            target.scrollIntoView({
                behavior: "smooth",
                block: "start"
            });

        } catch (error) {

            if (requestId === detailRequest) {

                target.textContent =
                    "Unable to load records: "
                    + error.message;

            }

        }

    }


    // ======================================
    // EXPORT DATABASE RECORDS AS CSV
    // ======================================

    function csvCell(value) {

        if (value === null || value === undefined) {

            return '""';

        }

        let text = String(value);

        // Prevent spreadsheet formula injection.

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

    function exportCSV(rows, experiment, kind) {

        if (!rows.length) {

            alert("No saved records to export.");

            return;

        }

        const columns = [...new Set([

            "experiment_id",

            "experiment_label",

            "timestamp_utc",

            "elapsed_seconds",

            "role",

            ...rows.flatMap(row =>
                Object.keys(row)
            )

        ])];

        const content = [

            columns.map(csvCell).join(","),

            ...rows.map(row =>

                columns.map(key =>
                    csvCell(row[key])
                ).join(",")

            )

        ].join("\r\n");

        const blob = new Blob(

            ["\uFEFF", content],

            {
                type: "text/csv;charset=utf-8;"
            }

        );

        const url = URL.createObjectURL(blob);

        const anchor =
            document.createElement("a");

        anchor.href = url;

        anchor.download =

            "SmartCareShield_History_"

            + experiment.role + "_"

            + experiment.id + "_"

            + kind + ".csv";

        document.body.appendChild(anchor);

        anchor.click();

        anchor.remove();

        setTimeout(
            () => URL.revokeObjectURL(url),
            1000
        );

    }


    // ======================================
    // DELETE SAVED EXPERIMENT
    // ======================================

    async function deleteExperiment(experiment) {

        if (jobs.has(experiment.id)) {

            alert(
                "Stop recording and wait for all "
                + "pending records to save first."
            );

            return;

        }

        const confirmed = confirm(

            "Permanently delete this experiment?\n\n"

            + experiment.label

        );

        if (!confirmed) return;

        await request(

            "/experiments/" + experiment.id,

            "DELETE"

        );

        detailRequest++;

        $("historyDetails").replaceChildren();

        await refreshHistory();

    }


    // ======================================
    // HISTORY NAVIGATION
    // ======================================

    window.smartShieldHistoryRefresh = function() {

        refreshHistory();

    };

    $("historyRefresh").onclick = refreshHistory;

    $("historyPrevious").onclick = () => {

        pageOffset = Math.max(
            0,
            pageOffset - PAGE_SIZE
        );

        refreshHistory();

    };

    $("historyNext").onclick = () => {

        pageOffset += PAGE_SIZE;

        refreshHistory();

    };

    $("databaseRetry").onclick = syncPending;


    // ======================================
    // WARN BEFORE LOSING UNSAVED DATA
    // ======================================

    window.addEventListener(

        "beforeunload",

        event => {

            const unsaved = [...jobs.values()]

                .some(job =>

                    !job.registered
                    || pendingCount(job) > 0

                );

            if (unsaved) {

                event.preventDefault();

                event.returnValue = "";

            }

        }

    );


    // ======================================
    // START HISTORY SERVICES
    // ======================================

    setInterval(
        syncPending,
        SAVE_INTERVAL
    );

    setInterval(
        updateSaveStatus,
        1000
    );

    updateSaveStatus();

})();
