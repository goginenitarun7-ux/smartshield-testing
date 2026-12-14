
// ==========================================
// SMARTCARE SHIELD
// MULTIPLE ROI + EXACT BOUNDARY MERGING
// ==========================================

(() => {

    const video = $("liveVideo");
    const container = $("videoContainer");

    const manualBtn = $("manualRoiBtn");
    const autoBtn = $("autoRoiBtn");

    const MANUAL_COLOR = "#43dbbd";
    const AUTO_COLOR = "#6199e8";
    const MERGED_COLOR = "#c29aff";

    const MIN_CONFIDENCE = 0.50;
    const DETECTION_INTERVAL = 1200;

    const MAX_AUTO_REGIONS = 40;

    let activeSession = null;

    let model = null;
    let modelPromise = null;

    let bodyModule = null;

    async function loadBodyModule() {

        if (!bodyModule) {

            bodyModule = await import(
                "/static/body-detector.mjs"
            );

        }

        await bodyModule.loadBodyDetector();

        return bodyModule;

    }

    let selecting = false;
    let dragging = false;
    let saving = false;
    let refreshing = false;
    let detecting = false;

    let startPoint = null;
    let draft = null;
    let pointerId = null;

    let aiError = "";
    let nextInference = 0;

    let geometry = null;


    // ======================================
    // DEFAULT SHARED STATE
    // ======================================

    function emptyState() {

        return {

            manual_regions: [],
            auto_regions: [],

            auto_enabled: false,

            detector_mode: "objects",

            targets: [
                "bottle",
                "head",
                "left_hand",
                "right_hand"
            ],

            inference_ms: null,

            auto_epoch: 0,

            revision: -1

        };

    }

    let state = emptyState();


    // ======================================
    // OBJECT TARGET SELECTION PANEL
    // ======================================

    const targetPanel =
        document.createElement("div");

    Object.assign(targetPanel.style, {

        background: "#080f1c",
        border: "1px solid #43dbbd",
        borderRadius: "8px",
        padding: "14px",
        marginBottom: "15px"

    });

    const heading = document.createElement("h4");

    heading.textContent = "AI DETECTION TARGETS";

    heading.style.color = MANUAL_COLOR;
    heading.style.margin = "0 0 8px";

    const hint = document.createElement("p");

    hint.textContent =
        "Select one or more objects.";

    hint.style.fontSize = "12px";

    targetPanel.append(heading, hint);


    // ======================================
    // SUPPORTED OBJECT CLASSES
    // ======================================

    const bodyChoices = [

        ["head", "Head / Face"],
        ["shoulders", "Shoulders"],
        ["chest", "Chest"],
        ["abdomen", "Abdomen"],

        ["left_arm", "Left Arm"],
        ["right_arm", "Right Arm"],

        ["left_elbow", "Left Elbow"],
        ["right_elbow", "Right Elbow"],

        ["left_hand", "Left Hand"],
        ["right_hand", "Right Hand"],

        ["left_leg", "Left Leg"],
        ["right_leg", "Right Leg"],

        ["left_knee", "Left Knee"],
        ["right_knee", "Right Knee"],

        ["left_foot", "Left Foot"],
        ["right_foot", "Right Foot"]

    ];

    const BODY_TARGETS = new Set(
        bodyChoices.map(item => item[0])
    );

    const targets = [

        ["any", "All Objects"],
        ["bottle", "Bottle"],
        ["person", "Person"],
        ["cell phone", "Mobile Phone"],
        ["cup", "Cup"],
        ["laptop", "Laptop"],
        ["book", "Book"],
        ["clock", "Clock"],
        ["keyboard", "Keyboard"],
        ["mouse", "Mouse"],
        ["scissors", "Scissors"],
        ["chair", "Chair"],
        ["tv", "Television"],
        ["remote", "Remote Control"],
        ["backpack", "Backpack"],
        ["sports ball", "Sports Ball"]

    ];

    targets.push(...bodyChoices);

    const modeSelect =
        document.createElement("select");

    modeSelect.id = "roiDetectorMode";

    modeSelect.style.cssText = `
        width:100%;
        padding:10px;
        margin:10px 0 15px;
        color:white;
        background:#101c2e;
        border:1px solid #30485e;
        border-radius:6px;
    `;

    modeSelect.innerHTML = `
        <option value="objects">
            General Objects - COCO-SSD
        </option>
        <option value="body">
            Human Anatomy - MediaPipe
        </option>
        <option value="hybrid">
            Hybrid Detection - Both Models
        </option>
    `;

    targetPanel.appendChild(modeSelect);

    function activeTargets() {

        return state.targets.filter(target => {

            const body = BODY_TARGETS.has(target);

            if (state.detector_mode === "body") {
                return body;
            }

            if (state.detector_mode === "objects") {
                return !body;
            }

            return true;

        });

    }

    const targetGrid =
        document.createElement("div");

    Object.assign(targetGrid.style, {

        display: "grid",

        gridTemplateColumns:
            "repeat(auto-fit, minmax(125px, 1fr))",

        gap: "8px"

    });

    const checkboxes = new Map();

    for (const [value, name] of targets) {

        const label =
            document.createElement("label");

        Object.assign(label.style, {

            display: "flex",
            alignItems: "center",
            gap: "7px",
            background: "#101c2e",
            padding: "8px",
            borderRadius: "6px",
            fontSize: "12px",
            cursor: "pointer"

        });

        const checkbox =
            document.createElement("input");

        checkbox.type = "checkbox";
        checkbox.value = value;

        checkbox.checked = value === "bottle";

        checkbox.style.width = "auto";
        checkbox.style.margin = "0";
        checkbox.style.accentColor = MANUAL_COLOR;

        const text = document.createElement("span");

        text.textContent = name;

        label.append(checkbox, text);

        targetGrid.appendChild(label);

        checkboxes.set(value, checkbox);

        checkbox.onchange = () => {

            changeTargets(value);

        };

    }

    targetPanel.appendChild(targetGrid);

    container.before(targetPanel);


    // ======================================
    // OVERLAY FOR ROI BOUNDARIES
    // ======================================

    const overlay = document.createElement("div");

    Object.assign(overlay.style, {

        position: "absolute",
        inset: "0",
        zIndex: "10",
        pointerEvents: "none",
        touchAction: "none",
        overflow: "hidden"

    });

    container.appendChild(overlay);


    const canvas = document.createElement("canvas");

    Object.assign(canvas.style, {

        position: "absolute",
        inset: "0",
        width: "100%",
        height: "100%",
        pointerEvents: "none"

    });

    overlay.appendChild(canvas);

    const ctx = canvas.getContext("2d");


    // ======================================
    // MANUAL ROI CONTROLS
    // ======================================

    const undoBtn = document.createElement("button");

    undoBtn.textContent = "Undo ROI";

    manualBtn.after(undoBtn);


    const clearBtn =
        document.createElement("button");

    clearBtn.textContent = "Clear Manual ROIs";

    undoBtn.after(clearBtn);


    const info = document.createElement("p");

    info.style.color = "#8da2ba";
    info.style.fontSize = "13px";

    document.querySelector(".video-controls")
        .after(info);


    // ======================================
    // ROI REGION MANAGEMENT PANEL
    // ======================================

    const regionPanel =
        document.createElement("section");

    regionPanel.className = "panel";

    regionPanel.style.marginTop = "15px";

    const regionHeading =
        document.createElement("h3");

    regionHeading.textContent = "ROI Management";

    const regionList =
        document.createElement("div");

    regionPanel.append(
        regionHeading,
        regionList
    );

    document.querySelector(".video-panel")
        .appendChild(regionPanel);


    // ======================================
    // AI CONTROLLER METRICS
    // ======================================

    const aiPanel =
        $("roiConfidence").closest(".panel");

    function addMetric(title) {

        const row = document.createElement("div");

        row.className = "metric";

        const label = document.createElement("span");
        label.textContent = title;

        const value = document.createElement("strong");
        value.textContent = "—";

        row.append(label, value);

        aiPanel.appendChild(row);

        return value;

    }

    const manualCount = addMetric("Manual ROIs");

    const autoCount = addMetric("Automatic ROIs");

    const mergedCount = addMetric("Effective Regions");

    const manualArea = addMetric("Manual ROI Area");

    const autoArea = addMetric("Automatic ROI Area");

    const combinedArea = addMetric("Combined ROI Area");

    const backgroundArea = addMetric("Background Area");

    const detectedObjects = addMetric("Detected Objects");

    const inferenceTime = addMetric("Inference Time");

    const modelLabel = addMetric("Detection Model");

    modelLabel.textContent = "COCO-SSD";


    // ======================================
    // VIDEO AVAILABILITY
    // ======================================

    function videoAvailable() {

        return Boolean(

            currentSession
            && video.srcObject
            && video.videoWidth > 0
            && video.videoHeight > 0
            && video.readyState >= 2

            && (
                currentSession.role !== "host"
                || cameraTrack?.enabled
            )

        );

    }


    function clamp(value) {

        return Math.max(0, Math.min(1, value));

    }


    // ======================================
    // VIDEO COORDINATES
    // ======================================

    function videoBounds() {

        if (!videoAvailable()) return null;

        const box = video.getBoundingClientRect();

        const layer =
            overlay.getBoundingClientRect();

        const scale = Math.min(

            box.width / video.videoWidth,

            box.height / video.videoHeight

        );

        const width = video.videoWidth * scale;

        const height = video.videoHeight * scale;

        if (!width || !height) return null;

        const left =
            box.left + (box.width - width) / 2;

        const top =
            box.top + (box.height - height) / 2;

        return {

            left,
            top,
            width,
            height,

            offsetX: left - layer.left,

            offsetY: top - layer.top

        };

    }


    function getPoint(event, restrict = false) {

        const bounds = videoBounds();

        if (!bounds) return null;

        const x =

            (event.clientX - bounds.left)
            / bounds.width;

        const y =

            (event.clientY - bounds.top)
            / bounds.height;

        if (
            restrict
            && (x < 0 || x > 1 || y < 0 || y > 1)
        ) return null;

        return {

            x: clamp(x),

            y: clamp(y)

        };

    }


    function makeRegion(a, b) {

        return {

            x: Math.min(a.x, b.x),

            y: Math.min(a.y, b.y),

            width: Math.abs(a.x - b.x),

            height: Math.abs(a.y - b.y)

        };

    }


    // ======================================
    // GET ALL SOURCE REGIONS
    // ======================================

    function getRegions() {

        const manual = state.manual_regions.map(

            item => ({

                ...item.region,

                type: "manual"

            })

        );

        const automatic = state.auto_enabled

            ? state.auto_regions.map(

                item => ({

                    ...item.region,

                    type: "auto"

                })

            )

            : [];

        return [...manual, ...automatic];

    }


    // ======================================
    // EXACT GEOMETRIC UNION ALGORITHM
    //
    // 1. Divide space using rectangle edges.
    // 2. Mark cells belonging to any ROI.
    // 3. Group touching cells.
    // 4. Extract only exposed boundaries.
    // 5. Calculate area without duplication.
    // ======================================

    function buildUnion(regions) {

        const result = {

            area: 0,

            manualArea: 0,

            autoArea: 0,

            components: []

        };

        if (!regions.length) return result;


        // Normalize floating-point coordinates.

        const round = n =>

            Math.round(clamp(n) * 1000000)
            / 1000000;


        const rectangles = regions.map(r => ({

            x1: round(r.x),

            y1: round(r.y),

            x2: round(r.x + r.width),

            y2: round(r.y + r.height),

            type: r.type

        })).filter(r =>

            r.x2 > r.x1

            && r.y2 > r.y1

        );


        const xs = [...new Set(

            rectangles.flatMap(r => [

                r.x1, r.x2

            ])

        )].sort((a, b) => a - b);


        const ys = [...new Set(

            rectangles.flatMap(r => [

                r.y1, r.y2

            ])

        )].sort((a, b) => a - b);


        const cols = xs.length - 1;

        const rows = ys.length - 1;

        if (cols <= 0 || rows <= 0) {

            return result;

        }


        // Cell values:
        // 0 = background
        // 1 = manual ROI
        // 2 = automatic ROI
        // 3 = both

        const grid = Array.from(

            { length: rows },

            () => new Uint8Array(cols)

        );


        const xIndex = new Map(

            xs.map((value, i) => [value, i])

        );

        const yIndex = new Map(

            ys.map((value, i) => [value, i])

        );


        // Mark rectangle coverage.

        for (const r of rectangles) {

            const value =

                r.type === "manual" ? 1 : 2;

            for (

                let y = yIndex.get(r.y1);

                y < yIndex.get(r.y2);

                y++

            ) {

                for (

                    let x = xIndex.get(r.x1);

                    x < xIndex.get(r.x2);

                    x++

                ) {

                    grid[y][x] |= value;

                }

            }

        }


        // Calculate unique ROI area.

        for (let y = 0; y < rows; y++) {

            for (let x = 0; x < cols; x++) {

                const value = grid[y][x];

                if (!value) continue;

                const area =

                    (xs[x + 1] - xs[x])

                    * (ys[y + 1] - ys[y]);

                result.area += area;

                if (value & 1) {

                    result.manualArea += area;

                }

                if (value & 2) {

                    result.autoArea += area;

                }

            }

        }


        const visited = Array.from(

            { length: rows },

            () => new Uint8Array(cols)

        );


        const occupied = (x, y) =>

            x >= 0

            && y >= 0

            && x < cols

            && y < rows

            && grid[y][x] !== 0;


        // Flood-fill connected ROI components.

        for (let sy = 0; sy < rows; sy++) {

            for (let sx = 0; sx < cols; sx++) {

                if (

                    !grid[sy][sx]

                    || visited[sy][sx]

                ) continue;


                const component = {

                    edges: [],

                    cells: [],

                    type: 0,

                    area: 0

                };


                const stack = [[sx, sy]];

                visited[sy][sx] = 1;


                while (stack.length) {

                    const [x, y] = stack.pop();

                    const x1 = xs[x];

                    const x2 = xs[x + 1];

                    const y1 = ys[y];

                    const y2 = ys[y + 1];


                    component.type |= grid[y][x];

                    component.area +=

                        (x2 - x1) * (y2 - y1);


                    component.cells.push({

                        x: x1,

                        y: y1,

                        width: x2 - x1,

                        height: y2 - y1

                    });


                    // Only create a boundary
                    // when the neighbor is empty.

                    if (!occupied(x, y - 1)) {

                        component.edges.push([

                            x1, y1, x2, y1

                        ]);

                    }

                    if (!occupied(x, y + 1)) {

                        component.edges.push([

                            x1, y2, x2, y2

                        ]);

                    }

                    if (!occupied(x - 1, y)) {

                        component.edges.push([

                            x1, y1, x1, y2

                        ]);

                    }

                    if (!occupied(x + 1, y)) {

                        component.edges.push([

                            x2, y1, x2, y2

                        ]);

                    }


                    // Connect edge-touching cells.

                    const neighbors = [

                        [x - 1, y],

                        [x + 1, y],

                        [x, y - 1],

                        [x, y + 1]

                    ];


                    for (const [nx, ny] of neighbors) {

                        if (

                            occupied(nx, ny)

                            && !visited[ny][nx]

                        ) {

                            visited[ny][nx] = 1;

                            stack.push([nx, ny]);

                        }

                    }

                }

                result.components.push(component);

            }

        }

        return result;

    }


    // ======================================
    // REBUILD MERGED ROI GEOMETRY
    // ======================================

    function rebuildGeometry() {

        geometry = buildUnion(getRegions());

    }


    // ======================================
    // COMPONENT BORDER COLOR
    // ======================================

    function componentColor(type) {

        if (type === 3) return MERGED_COLOR;

        if (type === 2) return AUTO_COLOR;

        return MANUAL_COLOR;

    }


    // ======================================
    // DRAW EXACT MERGED ROI BOUNDARIES
    // ======================================

    function renderROI() {

        const size =
            overlay.getBoundingClientRect();

        const dpr = window.devicePixelRatio || 1;

        const width =
            Math.round(size.width * dpr);

        const height =
            Math.round(size.height * dpr);

        if (
            canvas.width !== width
            || canvas.height !== height
        ) {

            canvas.width = width;
            canvas.height = height;

        }

        ctx.setTransform(
            dpr, 0, 0, dpr, 0, 0
        );

        ctx.clearRect(
            0, 0, size.width, size.height
        );

        const bounds = videoBounds();

        if (!bounds || !geometry) return;


        const px = value =>

            bounds.offsetX

            + value * bounds.width;


        const py = value =>

            bounds.offsetY

            + value * bounds.height;


        ctx.lineWidth = 2;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";

        ctx.setLineDash([]);


        for (
            const component
            of geometry.components
        ) {

            const color =
                componentColor(component.type);

            ctx.strokeStyle = color;

            ctx.beginPath();


            // Draw exposed edges only.
            // There are no internal ROI borders.

            for (const edge of component.edges) {

                const [x1, y1, x2, y2] = edge;

                ctx.moveTo(px(x1), py(y1));

                ctx.lineTo(px(x2), py(y2));

            }

            ctx.stroke();


            // Display one label per merged region.

            let anchor = component.cells[0];

            for (const cell of component.cells) {

                if (

                    cell.y < anchor.y

                    || (

                        cell.y === anchor.y

                        && cell.x < anchor.x

                    )

                ) {

                    anchor = cell;

                }

            }


            const title =

                component.type === 3

                    ? "MERGED ROI"

                    : component.type === 2

                        ? "AI ROI"

                        : "MANUAL ROI";


            const label =

                title

                + " "

                + (component.area * 100)
                    .toFixed(1)

                + "%";


            ctx.font = "bold 11px Arial";

            const labelWidth =
                ctx.measureText(label).width + 12;

            const lx = Math.max(

                bounds.offsetX,

                Math.min(

                    px(anchor.x),

                    bounds.offsetX

                    + bounds.width

                    - labelWidth

                )

            );

            const ly = Math.max(

                bounds.offsetY,

                py(anchor.y) - 18

            );


            ctx.fillStyle = color;

            ctx.fillRect(

                lx, ly, labelWidth, 18

            );

            ctx.fillStyle = "#08111e";

            ctx.fillText(

                label,

                lx + 6,

                ly + 13

            );

        }


        // Show current manual drawing.

        if (dragging && draft) {

            ctx.strokeStyle = MANUAL_COLOR;

            ctx.setLineDash([6, 4]);

            ctx.strokeRect(

                px(draft.x),

                py(draft.y),

                draft.width * bounds.width,

                draft.height * bounds.height

            );

            ctx.setLineDash([]);

        }

    }


    // ======================================
    // UPDATE ROI REGION MANAGEMENT LIST
    // ======================================

    function renderRegionList() {

        regionList.replaceChildren();


        if (!state.manual_regions.length) {

            const empty =
                document.createElement("p");

            empty.textContent = "No manual regions.";

            regionList.appendChild(empty);

        }


        state.manual_regions.forEach(

            (item, index) => {

                const row =
                    document.createElement("div");

                row.className = "metric";

                const label =
                    document.createElement("span");

                const area =

                    item.region.width

                    * item.region.height

                    * 100;


                label.textContent =

                    "Manual ROI "

                    + (index + 1)

                    + " | "

                    + area.toFixed(1)

                    + "% | "

                    + item.selected_by;


                const button =
                    document.createElement("button");

                button.textContent = "Remove";

                button.style.color = "#ff8181";

                button.onclick = () => {

                    saveChange(

                        "/manual/" + item.id,

                        "DELETE"

                    );

                };

                row.append(label, button);

                regionList.appendChild(row);

            }

        );


        for (const detection of state.auto_regions) {

            const row =
                document.createElement("div");

            row.className = "metric";

            const label =
                document.createElement("span");

            label.textContent =

                "AI: " + detection.object_name;

            label.style.color = AUTO_COLOR;

            const confidence =
                document.createElement("strong");

            confidence.textContent =

                (detection.confidence * 100)
                    .toFixed(1)

                + "%"

                + (
                    BODY_TARGETS.has(
                        detection.object_name
                    )
                        ? " visibility"
                        : " confidence"
                );

    row.append(label, confidence);

            regionList.appendChild(row);

        }

    }


    // ======================================
    // UPDATE AI CONTROLLER INFORMATION
    // ======================================

    function renderInformation() {

        const manual = state.manual_regions.length;

        const automatic = state.auto_regions.length;

        $("roiMode").textContent =

            manual && state.auto_enabled

                ? "Manual + Auto"

                : state.auto_enabled

                    ? "Automatic"

                    : manual

                        ? "Manual"

                        : "Inactive";


        manualCount.textContent = manual;

        autoCount.textContent = automatic;


        mergedCount.textContent =

            geometry?.components.length || 0;


        manualArea.textContent =

            ((geometry?.manualArea || 0) * 100)
                .toFixed(2)

            + "%";


        autoArea.textContent =

            ((geometry?.autoArea || 0) * 100)
                .toFixed(2)

            + "%";


        const total =

            clamp(geometry?.area || 0);


        combinedArea.textContent =

            (total * 100).toFixed(2) + "%";


        backgroundArea.textContent =

            ((1 - total) * 100).toFixed(2) + "%";


        const names = [...new Set(

            state.auto_regions.map(

                item => item.object_name

            )

        )];


        detectedObjects.textContent =

            names.join(", ") || "—";


        const objectScores = state.auto_regions

            .filter(item =>
                !BODY_TARGETS.has(item.object_name)
            )

            .map(item => item.confidence)

            .filter(Number.isFinite);

        const bodyScores = state.auto_regions

            .filter(item =>
                BODY_TARGETS.has(item.object_name)
            )

            .map(item => item.confidence)

            .filter(Number.isFinite);

        function averageScore(values) {

            if (!values.length) return null;

            return (

                values.reduce((a, b) => a + b, 0)

                / values.length * 100

            ).toFixed(1) + "%";

        }

        const scores = [];

        if (objectScores.length) {

            scores.push(
                "Object: " + averageScore(objectScores)
            );

        }

        if (bodyScores.length) {

            scores.push(
                "Body visibility: " + averageScore(bodyScores)
            );

        }

        $("roiConfidence").textContent =
            scores.join(" | ") || "-";

    inferenceTime.textContent =

            state.inference_ms !== null

                ? state.inference_ms.toFixed(1)

                    + " ms"

                : "—";


        autoBtn.textContent =

            state.auto_enabled

                ? "Auto ROI ON"

                : "Auto ROI OFF";


        autoBtn.style.color =

            state.auto_enabled ? AUTO_COLOR : "";


        manualBtn.textContent =

            selecting

                ? "Finish Drawing"

                : "Add Manual ROI";


        manualBtn.style.color =

            selecting || manual

                ? MANUAL_COLOR

                : "";


        const modelNames = {

            objects: "COCO-SSD",

            body: "MediaPipe Pose Lite",

            hybrid: "COCO-SSD + MediaPipe"

        };

        modelLabel.textContent =
            modelNames[state.detector_mode] || "-";

        const selected = activeTargets();

        hint.textContent =

            state.auto_enabled

                ? "AI active: "
                    + (selected.join(", ")
                        || "No targets selected")

                : "Select targets, then enable Auto ROI.";

    if (selecting) {

            info.textContent =

                "Draw multiple regions. "

                + "Click Finish Drawing when done.";

        } else if (aiError && state.auto_enabled) {

            info.textContent = aiError;

        } else {

            info.textContent =

                manual + " manual + "

                + automatic + " automatic | "

                + (geometry?.components.length || 0)

                + " effective regions";

        }

    }


    // ======================================
    // BACKEND API
    // ======================================

    async function roiAPI(

        session,

        path = "",

        method = "GET",

        body = null

    ) {

        const options = {

            method,

            cache: "no-store",

            headers: {

                "Authorization":

                    "Bearer " + session.token,

                "Content-Type":

                    "application/json"

            }

        };

        if (body !== null) {

            options.body = JSON.stringify(body);

        }

        const response = await fetch(

            "/api/sessions/"

            + session.session_id

            + "/roi"

            + path,

            options

        );

        const data = await response.json();

        if (!response.ok) {

            const error = new Error(

                typeof data.detail === "string"

                    ? data.detail

                    : "ROI request failed"

            );

            error.status = response.status;

            throw error;

        }

        return data;

    }


    // ======================================
    // APPLY SERVER STATE
    // ======================================

    function applyState(data) {

        if (data.revision <= state.revision) return;

        if (data.auto_epoch !== state.auto_epoch) {

            aiError = "";

        }

        state = data;

        if (!saving) {

            syncCheckboxes();

        }

        rebuildGeometry();

        renderROI();

        renderInformation();

        renderRegionList();

    }


    function syncCheckboxes() {

        modeSelect.value = state.detector_mode;

        for (const [value, checkbox] of checkboxes) {

            checkbox.checked =
                state.targets.includes(value);

            const isBody = BODY_TARGETS.has(value);

            const visible =

                state.detector_mode === "hybrid"

                || (
                    state.detector_mode === "body"
                    && isBody
                )

                || (
                    state.detector_mode === "objects"
                    && !isBody
                );

            checkbox.closest("label").style.display =
                visible ? "flex" : "none";

        }

    }

    async function saveChange(

        path,

        method,

        body = null

    ) {

        syncSession();

        if (!currentSession || saving) return;

        const session = currentSession;

        saving = true;

        try {

            const data = await roiAPI(

                session,

                path,

                method,

                body

            );

            if (currentSession === session) {

                applyState(data);

            }

        } catch (error) {

            if (currentSession === session) {

                alert(error.message);

            }

        } finally {

            if (currentSession === session) {

                saving = false;

                syncCheckboxes();

            }

        }

    }


    // ======================================
    // MULTIPLE TARGET SELECTION
    // ======================================

    async function changeTargets(changed) {

        if (!currentSession || saving) {

            syncCheckboxes();

            return;

        }

        const all = checkboxes.get("any");

        if (changed === "any" && all.checked) {

            for (const [value, box] of checkboxes) {

                if (
                    value !== "any"
                    && !BODY_TARGETS.has(value)
                ) {

                    box.checked = false;

                }

            }

        } else if (!BODY_TARGETS.has(changed)
                   && changed !== "any") {

            all.checked = false;

        }

        const selected = [...checkboxes.entries()]

            .filter(([value, box]) => box.checked)

            .map(([value]) => value);

        await saveChange(

            "/mode",

            "PUT",

            { targets: selected }

        );

    }

    modeSelect.onchange = async () => {

        if (!currentSession || saving) {

            syncCheckboxes();

            return;

        }

        await saveChange(

            "/mode",

            "PUT",

            { detector_mode: modeSelect.value }

        );

        syncCheckboxes();

    };

    autoBtn.onclick = async () => {

        await saveChange(

            "/mode",

            "PUT",

            { enabled: !state.auto_enabled }

        );

    };


    // ======================================
    // MANUAL ROI DRAWING MODE
    // ======================================

    function setSelecting(value) {

        selecting = value;

        overlay.style.pointerEvents =

            value ? "auto" : "none";

        overlay.style.cursor =

            value ? "crosshair" : "default";

        if (typeof selfPreview !== "undefined") {

            selfPreview.style.visibility =

                value ? "hidden" : "";

        }

        renderInformation();

    }


    function cancelDrag() {

        const id = pointerId;

        dragging = false;

        pointerId = null;

        draft = null;

        startPoint = null;

        if (

            id !== null

            && overlay.hasPointerCapture(id)

        ) {

            overlay.releasePointerCapture(id);

        }

        renderROI();

    }


    manualBtn.onclick = () => {

        if (!videoAvailable() || saving) return;

        if (selecting) {

            cancelDrag();

        }

        setSelecting(!selecting);

    };


    // ======================================
    // START MANUAL REGION
    // ======================================

    overlay.addEventListener(

        "pointerdown",

        event => {

            if (

                !selecting

                || dragging

                || saving

                || event.button !== 0

            ) return;

            const point = getPoint(event, true);

            if (!point) return;

            event.preventDefault();

            startPoint = point;

            draft = makeRegion(point, point);

            dragging = true;

            pointerId = event.pointerId;

            overlay.setPointerCapture(pointerId);

            renderROI();

        }

    );


    // ======================================
    // DRAG MANUAL REGION
    // ======================================

    overlay.addEventListener(

        "pointermove",

        event => {

            if (

                !dragging

                || event.pointerId !== pointerId

            ) return;

            const point = getPoint(event);

            if (!point) return;

            draft = makeRegion(

                startPoint,

                point

            );

            renderROI();

        }

    );


    // ======================================
    // ADD MANUAL ROI WITHOUT REPLACING OTHERS
    // ======================================

    overlay.addEventListener(

        "pointerup",

        async event => {

            if (

                !dragging

                || event.pointerId !== pointerId

            ) return;

            const point = getPoint(event);

            const region = point

                ? makeRegion(startPoint, point)

                : null;

            cancelDrag();


            if (

                !region

                || region.width < 0.01

                || region.height < 0.01

            ) return;


            await saveChange(

                "/manual",

                "POST",

                { region }

            );


            // Stay in drawing mode so that
            // another ROI can be added.

        }

    );


    overlay.addEventListener(

        "pointercancel",

        cancelDrag

    );


    document.addEventListener(

        "keydown",

        event => {

            if (

                event.key === "Escape"

                && selecting

            ) {

                cancelDrag();

                setSelecting(false);

            }

        }

    );


    // ======================================
    // UNDO MOST RECENT MANUAL ROI
    // ======================================

    undoBtn.onclick = async () => {

        const last =

            state.manual_regions.at(-1);

        if (!last) return;

        await saveChange(

            "/manual/" + last.id,

            "DELETE"

        );

    };


    // ======================================
    // CLEAR MANUAL REGIONS ONLY
    // ======================================

    clearBtn.onclick = async () => {

        cancelDrag();

        setSelecting(false);

        await saveChange(

            "/manual",

            "DELETE"

        );

    };


    // ======================================
    // LOAD LOCAL AI MODEL
    // ======================================

    function loadScript(src) {

        return new Promise((resolve, reject) => {

            const script =

                document.createElement("script");

            script.src = src;

            script.onload = resolve;

            script.onerror = () => {

                script.remove();

                reject(

                    new Error("Cannot load " + src)

                );

            };

            document.head.appendChild(script);

        });

    }


    async function loadDetector() {

        if (model) return model;

        if (modelPromise) return modelPromise;

        modelPromise = (async () => {

            if (!window.tf) {

                await loadScript(

                    "/static/vendor/tf.min.js"

                );

            }

            if (!window.cocoSsd) {

                await loadScript(

                    "/static/vendor/coco-ssd.min.js"

                );

            }

            await tf.ready();

            model = await cocoSsd.load({

                base: "lite_mobilenet_v2",

                modelUrl:

                    "/static/vendor/coco/model.json"

            });

            return model;

        })();

        try {

            return await modelPromise;

        } finally {

            modelPromise = null;

        }

    }


    // ======================================
    // AI DETECTION ADAPTER
    // ======================================

    const detectionCanvas =

        document.createElement("canvas");

    const detectionContext =

        detectionCanvas.getContext("2d");


    async function detectObjects(

        detector,

        selectedTargets

    ) {

        if (!selectedTargets.length) return [];


        const scale = Math.min(

            1,

            320 / video.videoWidth

        );

        detectionCanvas.width = Math.max(

            1,

            Math.round(video.videoWidth * scale)

        );

        detectionCanvas.height = Math.max(

            1,

            Math.round(video.videoHeight * scale)

        );


        detectionContext.drawImage(

            video,

            0,

            0,

            detectionCanvas.width,

            detectionCanvas.height

        );


        const predictions = await detector.detect(

            detectionCanvas,

            MAX_AUTO_REGIONS,

            MIN_CONFIDENCE

        );


        return predictions

            .filter(prediction =>

                prediction.score >= MIN_CONFIDENCE

                && (

                    selectedTargets.includes("any")

                    || selectedTargets.includes(

                        prediction.class

                    )

                )

            )

            .sort((a, b) => b.score - a.score)

            .slice(0, MAX_AUTO_REGIONS)

            .map(prediction => {

                const [x, y, w, h] =

                    prediction.bbox;


                const x1 = clamp(

                    x / detectionCanvas.width

                );

                const y1 = clamp(

                    y / detectionCanvas.height

                );

                const x2 = clamp(

                    (x + w)

                    / detectionCanvas.width

                );

                const y2 = clamp(

                    (y + h)

                    / detectionCanvas.height

                );


                return {

                    object_name: prediction.class,

                    confidence: prediction.score,

                    region: {

                        x: x1,

                        y: y1,

                        width: x2 - x1,

                        height: y2 - y1

                    }

                };

            })

            .filter(item =>

                item.region.width > 0

                && item.region.height > 0

            );

    }


    // ======================================
    // HOST AI DETECTION LOOP
    // ======================================

    let lastVideoTime = -1;
    let lastFrameAt = 0;
    let lastSource = null;


    async function runAutoDetection() {

        syncSession();

        if (

            !currentSession
            || currentSession.role !== "host"
            || !state.auto_enabled
            || detecting
            || performance.now() < nextInference

        ) return;

        const session = currentSession;

        const epoch = state.auto_epoch;

        const source = video.srcObject;

        const mode = state.detector_mode;

        const selected = activeTargets();

        const objectTargets = selected.filter(
            target => !BODY_TARGETS.has(target)
        );

        const bodyTargets = selected.filter(
            target => BODY_TARGETS.has(target)
        );

        const useObjects =
            mode !== "body" && objectTargets.length > 0;

        const useBody =
            mode !== "objects" && bodyTargets.length > 0;

        detecting = true;

        function settingsCurrent() {

            return (

                currentSession === session

                && state.auto_epoch === epoch

                && state.auto_enabled

            );

        }

        try {

            let detections = [];

            let inferenceMs = null;

            if (lastSource !== source) {

                lastSource = source;

                lastVideoTime = -1;

                lastFrameAt = 0;

            }

            if (

                videoAvailable()

                && cameraTrack?.enabled

                && cameraTrack.readyState === "live"

                && (useObjects || useBody)

            ) {

                if (video.currentTime === lastVideoTime) {

                    if (
                        performance.now()
                        - lastFrameAt < 3000
                    ) return;

                } else {

                    lastVideoTime = video.currentTime;

                    lastFrameAt = performance.now();

                    let objectDetector = null;

                    let anatomicalDetector = null;

                    if (useObjects) {

                        if (!model) {

                            info.textContent =
                                "Loading COCO-SSD...";

                        }

                        objectDetector =
                            await loadDetector();

                    }

                    if (useBody) {

                        if (!bodyModule) {

                            info.textContent =
                                "Loading MediaPipe...";

                        }

                        anatomicalDetector =
                            await loadBodyModule();

                    }

                    if (

                        !settingsCurrent()

                        || video.srcObject !== source

                        || !videoAvailable()

                    ) return;

                    const started = performance.now();

                    let bodyRegions = [];

                    let objectRegions = [];

                    // Body detection.

                    if (anatomicalDetector) {

                        const result =
                            await anatomicalDetector
                                .detectBodyRegions(
                                    video,
                                    bodyTargets
                                );

                        bodyRegions = result.regions;

                    }

                    // General object detection.

                    if (objectDetector) {

                        if (

                            !settingsCurrent()

                            || video.srcObject !== source

                            || !videoAvailable()

                        ) return;

                        objectRegions =
                            await detectObjects(
                                objectDetector,
                                objectTargets
                            );

                    }

                    // Preserve anatomical targets first
                    // if the combined limit is exceeded.

                    detections = [

                        ...bodyRegions,

                        ...objectRegions

                    ].slice(0, MAX_AUTO_REGIONS);

                    inferenceMs =
                        performance.now() - started;

                }

            }

            if (!settingsCurrent()) return;

            if (

                video.srcObject !== source

                || !videoAvailable()

                || !cameraTrack?.enabled

                || cameraTrack.readyState !== "live"

            ) {

                detections = [];

                inferenceMs = null;

            }

            const data = await roiAPI(

                session,

                "/auto",

                "PUT",

                {

                    detections,

                    inference_ms: inferenceMs,

                    expected_epoch: epoch

                }

            );

            if (currentSession === session) {

                aiError = "";

                applyState(data);

            }

        } catch (error) {

            if (

                settingsCurrent()

                && error.status !== 409

            ) {

                aiError =
                    "AI error: " + error.message;

                renderInformation();

                console.error(error);

                nextInference =
                    performance.now() + 5000;

            }

        } finally {

            detecting = false;

        }

    }

    function syncSession() {

        if (activeSession === currentSession) return;

        activeSession = currentSession;

        state = emptyState();

        saving = false;

        refreshing = false;

        aiError = "";

        nextInference = 0;

        lastVideoTime = -1;

        lastFrameAt = 0;

        lastSource = null;

        cancelDrag();

        setSelecting(false);

        syncCheckboxes();

        rebuildGeometry();

        renderROI();

        renderInformation();

        renderRegionList();

    }


    // ======================================
    // SHARED ROI SYNCHRONIZATION
    // ======================================

    async function refreshROI() {

        syncSession();

        if (

            !currentSession

            || refreshing

            || saving

        ) return;


        const session = currentSession;

        refreshing = true;

        try {

            const data = await roiAPI(session);

            if (currentSession === session) {

                applyState(data);

            }

        } catch (error) {

            console.warn(

                "ROI synchronization:",

                error

            );

        } finally {

            if (currentSession === session) {

                refreshing = false;

            }

        }

    }


    // ======================================
    // UPDATE CONTROL AVAILABILITY
    // ======================================

    function updateControls() {

        syncSession();

        if (selecting && !videoAvailable()) {

            cancelDrag();

            setSelecting(false);

        }

        manualBtn.disabled =

            !videoAvailable() || saving;

        autoBtn.disabled =

            !currentSession || saving;

        undoBtn.disabled =

            !currentSession

            || !state.manual_regions.length

            || saving;

        clearBtn.disabled = undoBtn.disabled;


        modeSelect.disabled =
            !currentSession || saving;

        for (const checkbox of checkboxes.values()) {

            checkbox.disabled =

                !currentSession || saving;

        }

        renderROI();

    }


    // ======================================
    // RESIZE AND FULLSCREEN SUPPORT
    // ======================================

    const observer = new ResizeObserver(renderROI);

    observer.observe(container);


    video.addEventListener(

        "loadedmetadata",

        renderROI

    );


    document.addEventListener(

        "fullscreenchange",

        renderROI

    );


    // ======================================
    // START MULTI-ROI SYSTEM
    // ======================================

    rebuildGeometry();

    renderInformation();

    renderRegionList();

    updateControls();


    syncCheckboxes();

    setInterval(refreshROI, 500);

    setInterval(updateControls, 200);

    setInterval(

        runAutoDetection,

        DETECTION_INTERVAL

    );

})();
