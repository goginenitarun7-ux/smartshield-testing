
// ==========================================
// SMARTCARE SHIELD
// ANATOMICAL ROI DETECTOR
// ==========================================

import {
    FilesetResolver,
    PoseLandmarker
} from "./vendor/mediapipe/vision_bundle.mjs";


const MODEL_ROOT = "/static/vendor/mediapipe";

const MIN_VISIBILITY = 0.60;

let detector = null;
let loading = null;


// ==========================================
// AVAILABLE BODY REGIONS
// ==========================================

export const BODY_TARGETS = [

    "head",
    "shoulders",
    "chest",
    "abdomen",

    "left_arm",
    "right_arm",

    "left_elbow",
    "right_elbow",

    "left_hand",
    "right_hand",

    "left_leg",
    "right_leg",

    "left_knee",
    "right_knee",

    "left_foot",
    "right_foot"

];


// ==========================================
// INITIALIZE MEDIAPIPE
// ==========================================

export async function loadBodyDetector() {

    if (detector) return detector;

    if (!loading) {

        loading = (async () => {

            const vision =
                await FilesetResolver.forVisionTasks(
                    MODEL_ROOT + "/wasm"
                );

            detector =
                await PoseLandmarker.createFromOptions(
                    vision,
                    {
                        baseOptions: {

                            modelAssetPath:
                                MODEL_ROOT
                                + "/pose_landmarker_lite.task",

                            delegate: "CPU"

                        },

                        runningMode: "VIDEO",

                        numPoses: 2,

                        minPoseDetectionConfidence: 0.5,

                        minPosePresenceConfidence: 0.5,

                        minTrackingConfidence: 0.5,

                        outputSegmentationMasks: false

                    }
                );

            return detector;

        })().catch(error => {

            loading = null;

            throw error;

        });

    }

    return loading;

}


// ==========================================
// MATHEMATICAL UTILITIES
// ==========================================

function clamp(value) {

    return Math.max(0, Math.min(1, value));

}


function point(landmarks, index) {

    const item = landmarks[index];

    if (!item) return null;

    if (

        !Number.isFinite(item.x)

        || !Number.isFinite(item.y)

        || !Number.isFinite(item.visibility)

        || item.visibility < MIN_VISIBILITY

        || item.x < 0

        || item.x > 1

        || item.y < 0

        || item.y > 1

    ) {

        return null;

    }

    return {

        x: item.x,

        y: item.y,

        visibility: item.visibility

    };

}


function midpoint(a, b, fraction = 0.5) {

    if (!a || !b) return null;

    return {

        x: a.x + (b.x - a.x) * fraction,

        y: a.y + (b.y - a.y) * fraction,

        visibility: Math.min(
            a.visibility,
            b.visibility
        )

    };

}


// ==========================================
// CREATE NORMALIZED ROI
// ==========================================

function makeRegion(
    name,
    points,
    padding,
    width,
    height,
    topExtra = 0
) {

    const visible = points.filter(Boolean);

    if (!visible.length) return null;

    const xs = visible.map(
        p => p.x * width
    );

    const ys = visible.map(
        p => p.y * height
    );

    const x1 = clamp(
        (Math.min(...xs) - padding) / width
    );

    const y1 = clamp(
        (
            Math.min(...ys)
            - padding
            - topExtra
        ) / height
    );

    const x2 = clamp(
        (Math.max(...xs) + padding) / width
    );

    const y2 = clamp(
        (Math.max(...ys) + padding) / height
    );

    if (

        x2 - x1 < 0.01

        || y2 - y1 < 0.01

    ) return null;


    const visibility = visible.reduce(

        (total, p) => total + p.visibility,

        0

    ) / visible.length;


    return {

        object_name: name,

        confidence: visibility,

        region: {

            x: x1,

            y: y1,

            width: x2 - x1,

            height: y2 - y1

        }

    };

}


// ==========================================
// CONVERT LANDMARKS TO BODY REGIONS
// ==========================================

function poseToRegions(
    landmarks,
    targets,
    width,
    height
) {

    const regions = [];

    const get = index =>
        point(landmarks, index);

    const leftShoulder = get(11);
    const rightShoulder = get(12);

    const leftHip = get(23);
    const rightHip = get(24);


    // Estimate body scale for ROI padding.

    let bodyScale =
        Math.min(width, height) * 0.22;

    if (leftShoulder && rightShoulder) {

        bodyScale = Math.hypot(

            (
                leftShoulder.x
                - rightShoulder.x
            ) * width,

            (
                leftShoulder.y
                - rightShoulder.y
            ) * height

        );

    }

    bodyScale = Math.max(

        Math.min(width, height) * 0.05,

        bodyScale

    );


    function add(
        name,
        points,
        paddingFactor,
        minimumPoints,
        topExtra = 0
    ) {

        if (!targets.has(name)) return;

        const visible =
            points.filter(Boolean);

        if (visible.length < minimumPoints) {

            return;

        }

        const result = makeRegion(

            name,

            visible,

            Math.max(
                6,
                bodyScale * paddingFactor
            ),

            width,

            height,

            topExtra

        );

        if (result) regions.push(result);

    }


    // ======================================
    // HEAD AND FACE
    // ======================================

    const face = [

        get(0),
        get(2),
        get(5),
        get(7),
        get(8),
        get(9),
        get(10)

    ];

    const visibleFace =
        face.filter(Boolean);

    let headExtra = bodyScale * 0.14;

    if (visibleFace.length >= 3) {

        const faceYs = visibleFace.map(
            p => p.y * height
        );

        headExtra = Math.max(

            headExtra,

            (
                Math.max(...faceYs)
                - Math.min(...faceYs)
            ) * 0.65

        );

    }

    add(

        "head",

        face,

        0.15,

        3,

        headExtra

    );


    // ======================================
    // SHOULDERS
    // ======================================

    add(

        "shoulders",

        [
            leftShoulder,
            rightShoulder
        ],

        0.13,

        2

    );


    // ======================================
    // CHEST AND ABDOMEN
    //
    // Approximate external torso regions.
    // These are not organ detections.
    // ======================================

    const leftMidTorso = midpoint(

        leftShoulder,
        leftHip,
        0.5

    );

    const rightMidTorso = midpoint(

        rightShoulder,
        rightHip,
        0.5

    );

    add(

        "chest",

        [

            leftShoulder,
            rightShoulder,
            leftMidTorso,
            rightMidTorso

        ],

        0.08,

        4

    );

    add(

        "abdomen",

        [

            leftMidTorso,
            rightMidTorso,
            leftHip,
            rightHip

        ],

        0.08,

        4

    );


    // ======================================
    // ARMS AND ELBOWS
    // ======================================

    add(
        "left_arm",
        [get(11), get(13), get(15)],
        0.11,
        3
    );

    add(
        "right_arm",
        [get(12), get(14), get(16)],
        0.11,
        3
    );

    add(
        "left_elbow",
        [get(13)],
        0.12,
        1
    );

    add(
        "right_elbow",
        [get(14)],
        0.12,
        1
    );


    // ======================================
    // HANDS
    // ======================================

    if (get(15)) {

        add(

            "left_hand",

            [
                get(15),
                get(17),
                get(19),
                get(21)
            ],

            0.09,

            2

        );

    }

    if (get(16)) {

        add(

            "right_hand",

            [
                get(16),
                get(18),
                get(20),
                get(22)
            ],

            0.09,

            2

        );

    }


    // ======================================
    // LEGS AND KNEES
    // ======================================

    add(
        "left_leg",
        [get(23), get(25), get(27)],
        0.14,
        3
    );

    add(
        "right_leg",
        [get(24), get(26), get(28)],
        0.14,
        3
    );

    add(
        "left_knee",
        [get(25)],
        0.13,
        1
    );

    add(
        "right_knee",
        [get(26)],
        0.13,
        1
    );


    // ======================================
    // FEET
    // ======================================

    add(
        "left_foot",
        [get(27), get(29), get(31)],
        0.09,
        2
    );

    add(
        "right_foot",
        [get(28), get(30), get(32)],
        0.09,
        2
    );

    return regions;

}


// ==========================================
// DETECT SELECTED BODY REGIONS
// ==========================================

export async function detectBodyRegions(

    video,

    selectedTargets = BODY_TARGETS

) {

    if (

        !video

        || video.readyState < 2

        || !video.videoWidth

        || !video.videoHeight

    ) {

        return {

            regions: [],

            people: 0,

            inference_ms: null

        };

    }

    const model = await loadBodyDetector();

    const started = performance.now();

    const result = model.detectForVideo(

        video,

        started

    );

    const inferenceMs =
        performance.now() - started;

    const targets = new Set(selectedTargets);

    const regions = [];

    const poses = result.landmarks || [];

    for (const landmarks of poses) {

        regions.push(

            ...poseToRegions(

                landmarks,

                targets,

                video.videoWidth,

                video.videoHeight

            )

        );

    }

    return {

        regions,

        people: poses.length,

        inference_ms: inferenceMs

    };

}
