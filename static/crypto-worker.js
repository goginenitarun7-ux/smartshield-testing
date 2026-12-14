
// ==========================================
// SMARTCARE SHIELD - CRYPTO ENGINE
// AES-256-GCM FRAME ENCRYPTION
// ==========================================

const IV_LENGTH = 12;
const TAG_LENGTH = 16;


// Convert hexadecimal key to bytes

function hexToBytes(hex) {

    return Uint8Array.from(
        hex.match(/.{2}/g),
        byte => parseInt(byte, 16)
    );

}


// Derive a separate key for each media direction

async function deriveKey(options) {

    const encoder = new TextEncoder();

    const masterKey = await crypto.subtle.importKey(
        "raw",
        hexToBytes(options.key),
        "HKDF",
        false,
        ["deriveKey"]
    );

    return crypto.subtle.deriveKey(

        {
            name: "HKDF",
            hash: "SHA-256",

            salt: encoder.encode(
                options.sessionId
            ),

            info: encoder.encode(
                options.context
            )
        },

        masterKey,

        {
            name: "AES-GCM",
            length: 256
        },

        false,

        ["encrypt", "decrypt"]

    );

}


// Required codec header length
// The visual/audio content is encrypted.

function headerLength(data, kind) {

    if (kind === "audio") {

        // Opus configuration byte

        return 1;

    }

    // VP8 keyframe or delta frame

    const keyFrame = (data[0] & 1) === 0;

    return keyFrame ? 10 : 3;

}


// ==========================================
// SCRAMBLE / ENCRYPT FRAME
// ==========================================

async function encryptFrame(
    frame,
    key,
    kind
) {

    const original = new Uint8Array(frame.data);

    const length = headerLength(original, kind);

    if (original.length <= length) {

        throw new Error("Invalid media frame");

    }

    const header = original.slice(0, length);

    const payload = original.slice(length);

    // Generate a fresh 96-bit IV for each frame

    const iv = crypto.getRandomValues(
        new Uint8Array(IV_LENGTH)
    );

    const encrypted = new Uint8Array(

        await crypto.subtle.encrypt(

            {
                name: "AES-GCM",
                iv: iv,
                additionalData: header,
                tagLength: 128
            },

            key,

            payload

        )

    );

    // Frame structure:
    // Codec header + Ciphertext + Tag + IV

    const output = new Uint8Array(

        header.length
        + encrypted.length
        + iv.length

    );

    output.set(header, 0);

    output.set(
        encrypted,
        header.length
    );

    output.set(
        iv,
        header.length + encrypted.length
    );

    frame.data = output.buffer;

    return frame;

}


// ==========================================
// DESCRAMBLE / DECRYPT FRAME
// ==========================================

async function decryptFrame(
    frame,
    key,
    kind
) {

    const received = new Uint8Array(frame.data);

    const length = headerLength(received, kind);

    if (

        received.length
        <= length + IV_LENGTH + TAG_LENGTH

    ) {

        throw new Error("Invalid encrypted frame");

    }

    const header = received.slice(0, length);

    const iv = received.slice(-IV_LENGTH);

    const ciphertext = received.slice(

        length,

        received.length - IV_LENGTH

    );

    // Authentication fails if the key is wrong
    // or the encrypted data has been modified.

    const decrypted = new Uint8Array(

        await crypto.subtle.decrypt(

            {
                name: "AES-GCM",
                iv: iv,
                additionalData: header,
                tagLength: 128
            },

            key,

            ciphertext

        )

    );

    const restored = new Uint8Array(

        header.length + decrypted.length

    );

    restored.set(header, 0);

    restored.set(
        decrypted,
        header.length
    );

    frame.data = restored.buffer;

    return frame;

}


// ==========================================
// WEBRTC ENCODED TRANSFORM
// ==========================================

self.onrtctransform = event => {

    const transformer = event.transformer;

    const options = transformer.options;

    const keyPromise = deriveKey(options);

    let processed = 0;
    let failed = 0;

    let totalTime = 0;
    let totalBytes = 0;


    function report() {

        self.postMessage({

            type: "crypto_stats",

            id: options.id,

            operation: options.operation,

            kind: options.kind,

            processed: processed,

            failed: failed,

            totalBytes: totalBytes,

            averageMs: processed > 0

                ? totalTime / processed

                : null

        });

    }


    const transform = new TransformStream({

        async transform(frame, controller) {

            // Ignore empty frames.

            if (frame.data.byteLength === 0) {

                return;

            }

            const startTime = performance.now();

            try {

                const key = await keyPromise;

                let output;

                if (options.operation === "encrypt") {

                    output = await encryptFrame(

                        frame,
                        key,
                        options.kind

                    );

                } else {

                    output = await decryptFrame(

                        frame,
                        key,
                        options.kind

                    );

                }

                processed++;

                totalBytes += output.data.byteLength;

                totalTime +=
                    performance.now() - startTime;

                // Only successfully processed
                // frames are passed onward.

                controller.enqueue(output);

                if (
                    processed === 1
                    || processed % 20 === 0
                ) {

                    report();

                }

            } catch (error) {

                failed++;

                if (
                    failed === 1
                    || failed % 10 === 0
                ) {

                    report();

                }

                // FAIL CLOSED:
                // Never forward a failed frame
                // as unencrypted media.

            }

        }

    });


    transformer.readable

        .pipeThrough(transform)

        .pipeTo(transformer.writable)

        .catch(error => {

            // A closed peer can terminate the pipe.

            console.debug(
                "Media transform stopped:",
                error.message
            );

        });

};
