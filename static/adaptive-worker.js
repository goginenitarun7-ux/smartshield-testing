
// ==========================================
// SMARTCARE SHIELD
// BACKGROUND VIDEO PROCESSING WORKER
// ==========================================

let settings = {

    scale: 1,
    regions: [],
    receivedAt: -Infinity

};

let running = false;

let outputCanvas = null;
let outputContext = null;

let backgroundCanvas = null;
let backgroundContext = null;

let lastReport = 0;
let frameCount = 0;
let totalProcessingMs = 0;


// ==========================================
// INITIALIZE OFFSCREEN CANVASES
// ==========================================

function initializeCanvas(width, height) {

    if (!outputCanvas) {

        outputCanvas = new OffscreenCanvas(
            width,
            height
        );

        outputContext = outputCanvas.getContext(
            "2d",
            { alpha: false }
        );

        backgroundCanvas =
            new OffscreenCanvas(width, height);

        backgroundContext =
            backgroundCanvas.getContext(
                "2d",
                { alpha: false }
            );

    }

    if (
        outputCanvas.width !== width
        || outputCanvas.height !== height
    ) {

        outputCanvas.width = width;
        outputCanvas.height = height;

    }

}


// ==========================================
// PROCESS ONE RAW VIDEO FRAME
// ==========================================

function processFrame(frame) {

    const width = frame.displayWidth;
    const height = frame.displayHeight;

    initializeCanvas(width, height);

    const start = performance.now();

    // Ignore outdated ROI data.

    const fresh =
        performance.now()
        - settings.receivedAt < 3000;

    const regions =
        fresh ? settings.regions : [];

    const scale = settings.scale;


    // ======================================
    // FULL-DETAIL MODE
    // ======================================

    if (!regions.length || scale >= 1) {

        outputContext.drawImage(
            frame,
            0,
            0,
            width,
            height
        );

    } else {

        // ==================================
        // REDUCE BACKGROUND DETAIL
        // ==================================

        const lowWidth = Math.max(
            1,
            Math.round(width * scale)
        );

        const lowHeight = Math.max(
            1,
            Math.round(height * scale)
        );

        if (
            backgroundCanvas.width !== lowWidth
            || backgroundCanvas.height !== lowHeight
        ) {

            backgroundCanvas.width = lowWidth;
            backgroundCanvas.height = lowHeight;

        }

        backgroundContext.imageSmoothingEnabled =
            true;

        backgroundContext.imageSmoothingQuality =
            "high";

        backgroundContext.drawImage(
            frame,
            0,
            0,
            lowWidth,
            lowHeight
        );

        outputContext.imageSmoothingEnabled =
            true;

        outputContext.drawImage(
            backgroundCanvas,
            0,
            0,
            width,
            height
        );


        // ==================================
        // CREATE UNION OF ALL ROI REGIONS
        // ==================================

        outputContext.save();

        outputContext.beginPath();

        for (const region of regions) {

            const x1 = Math.max(
                0,
                Math.floor(region.x * width)
            );

            const y1 = Math.max(
                0,
                Math.floor(region.y * height)
            );

            const x2 = Math.min(
                width,
                Math.ceil(
                    (region.x + region.width)
                    * width
                )
            );

            const y2 = Math.min(
                height,
                Math.ceil(
                    (region.y + region.height)
                    * height
                )
            );

            if (x2 <= x1 || y2 <= y1) continue;

            outputContext.rect(
                x1,
                y1,
                x2 - x1,
                y2 - y1
            );

        }

        // Overlapping regions are restored
        // together using a single clipping mask.

        outputContext.clip("nonzero");


        // ==================================
        // RESTORE ORIGINAL ROI DETAIL
        // ==================================

        outputContext.drawImage(
            frame,
            0,
            0,
            width,
            height
        );

        outputContext.restore();

    }


    // ======================================
    // CREATE OUTPUT VIDEO FRAME
    // ======================================

    const options = {

        timestamp: frame.timestamp

    };

    if (frame.duration !== null) {

        options.duration = frame.duration;

    }

    const outputFrame = new VideoFrame(
        outputCanvas,
        options
    );

    totalProcessingMs +=
        performance.now() - start;

    return outputFrame;

}


// ==========================================
// CONTINUOUS RAW FRAME PROCESSING
// ==========================================

async function startProcessing(
    readable,
    writable
) {

    if (running) return;

    running = true;

    const reader = readable.getReader();

    const writer = writable.getWriter();

    let firstFrame = true;

    try {

        while (running) {

            const { value: frame, done } =
                await reader.read();

            if (done) break;

            let processedFrame = null;

            try {

                processedFrame =
                    processFrame(frame);

                await writer.write(
                    processedFrame
                );

                frameCount++;

            } finally {

                frame.close();

                if (processedFrame) {

                    processedFrame.close();

                }

            }


            // ==============================
            // REPORT PROCESSING TELEMETRY
            // ==============================

            const now = performance.now();

            if (
                firstFrame
                || now - lastReport >= 1000
            ) {

                const elapsed = now - lastReport;

                self.postMessage({

                    type: "stats",

                    fps:
                        firstFrame || elapsed <= 0
                            ? null
                            : frameCount * 1000
                                / elapsed,

                    processingMs:
                        totalProcessingMs
                        / Math.max(1, frameCount),

                    width: outputCanvas.width,

                    height: outputCanvas.height,

                    roiFresh:
                        now - settings.receivedAt
                        < 3000

                });

                firstFrame = false;

                lastReport = now;

                frameCount = 0;

                totalProcessingMs = 0;

            }

        }

        await writer.close();

        self.postMessage({
            type: "ended"
        });

    } catch (error) {

        self.postMessage({

            type: "error",

            message: error.message

        });

        try {
            await reader.cancel();
        } catch {}

        try {
            await writer.abort(error);
        } catch {}

    } finally {

        running = false;

        reader.releaseLock();

        writer.releaseLock();

    }

}


// ==========================================
// RECEIVE SETTINGS FROM MAIN WEBSITE
// ==========================================

self.onmessage = event => {

    const data = event.data;

    if (data.type === "start") {

        startProcessing(
            data.readable,
            data.writable
        );

    }

    if (data.type === "settings") {

        settings = {

            scale: data.scale,

            regions: data.regions || [],

            receivedAt:
                performance.now()
                - (data.ageMs || 0)

        };

    }

};
