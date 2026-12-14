
// ==========================================
// SMARTCARE SHIELD
// FUNCTIONAL DASHBOARD NAVIGATION
// ==========================================

(() => {

    const $id = id => document.getElementById(id);

    const sidebar = document.querySelector(".sidebar");
    const main = document.querySelector(".main");
    const monitorGrid = document.querySelector(".monitor-grid");
    const videoPanel = document.querySelector(".video-panel");
    const rightPanels = document.querySelector(".right-panels");

    if (!sidebar || !main || !monitorGrid || !videoPanel) {
        console.error(
            "Navigation: dashboard layout not found."
        );
        return;
    }

    // ======================================
    // LOCATE EXISTING MODULES
    // ======================================

    function panelFor(id) {
        return $id(id)?.closest(".panel") || null;
    }

    const panels = {
        history: panelFor("historyStatus"),
        network: panelFor("bandwidth"),
        ai: panelFor("roiConfidence"),
        participants: panelFor("participantList"),
        security: panelFor("cryptoStatus"),
        compression: panelFor("adaptiveMode"),
        risk: panelFor("riskValue"),
        rescue: panelFor("rescueState"),
        research: panelFor("researchStatus"),
        analytics: panelFor("analyticsChart"),
        stats: $id("frameFreshness")?.closest(".stats-grid")
    };

    // Locate the ROI elements created by roi.js.

    function findHeading(text) {

        return [...videoPanel.querySelectorAll(
            "h3, h4"
        )].find(element =>
            element.textContent.trim() === text
        );

    }

    const roiTargets =
        findHeading("AI DETECTION TARGETS")
        ?.parentElement || null;

    const roiManagement =
        findHeading("ROI Management")
        ?.closest(".panel") || null;

    const viewerSection =
        typeof viewerPanel !== "undefined"
        && viewerPanel instanceof HTMLElement
            ? viewerPanel
            : $id("viewerPanel");

    // ======================================
    // DEFINE WORKSPACES
    // ======================================

    const pages = [

        {
            id: "overview",
            icon: "01",
            title: "Overview",
            description: "Live system health and monitoring.",
            show: [
                "network",
                "ai",
                "participants",
                "stats"
            ]
        },

        {
            id: "live",
            icon: "02",
            title: "Live Stream",
            description: "Camera, audio and participant controls.",
            show: ["participants"]
        },

        {
            id: "roi",
            icon: "03",
            title: "ROI Manager",
            description: "Manual, automatic and merged ROI regions.",
            show: ["ai"]
        },

        {
            id: "compression",
            icon: "04",
            title: "Compression",
            description: "Adaptive video quality and background processing.",
            show: ["compression"]
        },

        {
            id: "security",
            icon: "05",
            title: "Media Security",
            description: "Encryption, decryption and media protection.",
            show: ["security"]
        },

        {
            id: "network",
            icon: "06",
            title: "Network Analytics",
            description: "Live WebRTC measurements and graphs.",
            show: ["network", "stats", "analytics"]
        },

        {
            id: "risk",
            icon: "07",
            title: "Risk Controller",
            description: "Network risk assessment and adaptation decisions.",
            show: ["risk"]
        },

        {
            id: "rescue",
            icon: "08",
            title: "Rescue Monitor",
            description: "Stale-video protection and connection recovery.",
            show: ["rescue"]
        },

        {
            id: "research",
            icon: "09",
            title: "Research Analytics",
            description: "Experiment recording and CSV export.",
            show: ["research"]
        }

    ];

    pages.push({

        id: "history",

        icon: "10",

        title: "Session History",

        description:
            "Persistent experiments and historical analytics.",

        show: ["history"]

    });

    let currentPage = "overview";

    // ======================================
    // BUILD NEW SIDEBAR
    // ======================================

    // Preserve the existing sidebar elements
    // instead of deleting them.

    for (const child of sidebar.children) {
        child.classList.add("ss-legacy-sidebar");
    }

    const navigation = document.createElement("nav");

    navigation.className = "ss-navigation";

    navigation.setAttribute(
        "aria-label",
        "SmartCare Shield navigation"
    );

    navigation.innerHTML = `
        <div class="ss-nav-brand">
            <strong>SMARTCARE SHIELD</strong>
            <span>Monitoring Console</span>
        </div>

        <div class="ss-nav-label">
            WORKSPACES
        </div>
    `;

    const navigationButtons = new Map();

    for (const page of pages) {

        const button = document.createElement("button");

        button.type = "button";
        button.className = "ss-nav-button";

        const icon = document.createElement("span");
        icon.className = "ss-nav-number";
        icon.textContent = page.icon;

        const label = document.createElement("span");
        label.textContent = page.title;

        button.append(icon, label);

        button.onclick = () => {
            openPage(page.id);
        };

        navigation.appendChild(button);

        navigationButtons.set(page.id, button);

    }

    // Future modules are explicitly disabled.

    const future = document.createElement("div");

    future.className = "ss-nav-future";

    future.innerHTML = `
        <div class="ss-nav-label">
            UPCOMING MODULES
        </div>

        

        <button disabled class="ss-nav-button">
            Device Management
        </button>

        <button disabled class="ss-nav-button">
            Settings
        </button>
    `;

    navigation.appendChild(future);

    sidebar.appendChild(navigation);

    // ======================================
    // WORKSPACE HEADER
    // ======================================

    const header = document.createElement("section");

    header.className = "ss-workspace-header";

    header.innerHTML = `
        <div>
            <div class="ss-workspace-label">
                SMARTCARE SHIELD
            </div>

            <h2 id="workspaceTitle">
                Overview
            </h2>

            <p id="workspaceDescription">
                Live system health and monitoring.
            </p>
        </div>

        <div id="workspaceSession"
            class="ss-session-indicator">
            OFFLINE
        </div>
    `;

    main.prepend(header);

    // PHASE 13 DASHBOARD POLISH

    for (const element of main.querySelectorAll("h1, h2, p")) {
        const text = element.textContent.trim();

        if (
            text === "Monitoring Dashboard"
            || text === "Secure real-time video and intelligent monitoring"
        ) {
            element.classList.add("ss-nav-hidden");
        }
    }


    // ======================================
    // OVERVIEW SUMMARY CARDS
    // ======================================

    const summary = document.createElement("section");

    summary.className = "ss-overview-cards";

    const metrics = [

        {
            id: "summaryConnection",
            label: "Connection",
            source: "rescueState"
        },

        {
            id: "summaryFPS",
            label: "Video FPS",
            source: "fps"
        },

        {
            id: "summaryBitrate",
            label: "Video Bitrate",
            source: "videoBitrate"
        },

        {
            id: "summaryRisk",
            label: "Network Risk",
            source: "riskValue"
        },

        {
            id: "summaryEncryption",
            label: "Media Security",
            source: "cryptoStatus"
        },

        {
            id: "summaryProfile",
            label: "Quality Profile",
            source: "adaptiveProfile"
        }

    ];

    for (const metric of metrics) {

        const card = document.createElement("div");

        card.className = "ss-overview-card";

        const label = document.createElement("span");

        label.textContent = metric.label;

        const value = document.createElement("strong");

        value.id = metric.id;
        value.textContent = "-";

        card.append(label, value);

        summary.appendChild(card);

    }

    header.after(summary);

    // ======================================
    // LIVE PREVIEW INFORMATION
    // ======================================

    const previewInfo = document.createElement("p");

    previewInfo.className = "ss-preview-info";

    previewInfo.textContent =
        "Live video remains active across all workspaces.";

    videoPanel.prepend(previewInfo);

    // ======================================
    // SAFE PANEL VISIBILITY
    // ======================================

    function setVisible(element, visible) {

        if (!element) return;

        // Never hide the main video panel
        // or one of its parent containers.

        if (
            element === videoPanel
            || element.contains(videoPanel)
        ) {
            return;
        }

        element.classList.toggle(
            "ss-nav-hidden",
            !visible
        );

    }

    // ======================================
    // OPEN SELECTED WORKSPACE
    // ======================================

    function openPage(pageId) {

        const page = pages.find(
            item => item.id === pageId
        );

        if (!page) return;

        currentPage = pageId;

        $id("workspaceTitle").textContent =
            page.title;

        $id("workspaceDescription").textContent =
            page.description;

        // Update active sidebar button.

        for (const [id, button] of navigationButtons) {

            const active = id === pageId;

            button.classList.toggle(
                "ss-nav-active",
                active
            );

            if (active) {
                button.setAttribute(
                    "aria-current",
                    "page"
                );
            } else {
                button.removeAttribute(
                    "aria-current"
                );
            }

        }

        // Group by actual DOM element so that
        // shared panels are not hidden twice.

        const visibility = new Map();

        for (const [name, element] of Object.entries(panels)) {

            if (!element) continue;

            visibility.set(
                element,
                Boolean(visibility.get(element))
                    || page.show.includes(name)
            );

        }

        for (const [element, visible] of visibility) {
            setVisible(element, visible);
        }

        // Overview cards appear only on Overview.

        setVisible(
            summary,
            pageId === "overview"
        );

        // ROI controls stay fully available
        // on ROI Manager and Live Stream.

        const showROI =
            pageId === "roi"
            || pageId === "live";

        setVisible(roiTargets, showROI);

        setVisible(roiManagement, showROI);

        setVisible(
            viewerSection,
            pageId === "live"
            || pageId === "overview"
        );

        // Hide empty right-hand column.

        if (rightPanels) {

            const visibleChildren =
                [...rightPanels.children].some(child =>
                    !child.classList.contains("ss-nav-hidden")
                );

            setVisible(
                rightPanels,
                visibleChildren
            );

            monitorGrid.classList.toggle(
                "ss-single-column",
                !visibleChildren
            );

        }

        // Keep video visible on all pages.
        // Use a compact layout outside the
        // primary video workspaces.

        const compact =
            !["overview", "live", "roi"]
                .includes(pageId);

        monitorGrid.classList.toggle(
            "ss-compact-video",
            compact
        );

        previewInfo.textContent = compact

            ? "Persistent live preview. Open Live Stream for the full workspace."

            : "Live video remains active across all workspaces.";

        if (pageId === "history") {

            window.smartShieldHistoryRefresh?.();

        }

        // No page reload or session reset.

        main.scrollTop = 0;
        window.scrollTo(0, 0);

        updateSummary();

        // Allow existing resize observers
        // and chart layouts to update.

        requestAnimationFrame(() => {
            window.dispatchEvent(
                new Event("resize")
            );
        });

    }

    // ======================================
    // LIVE SUMMARY TELEMETRY
    // ======================================

    function updateSummary() {

        const sessionActive =
            Boolean(currentSession);

        const sessionLabel =
            $id("workspaceSession");

        sessionLabel.textContent = sessionActive

            ? currentSession.role === "host"
                ? "HOST SESSION"
                : "VIEWER SESSION"

            : "OFFLINE";

        sessionLabel.classList.toggle(
            "ss-session-active",
            sessionActive
        );

        for (const metric of metrics) {

            const target = $id(metric.id);

            const source = $id(metric.source);

            if (!target) continue;

            let value =
                source?.textContent?.trim();

            if (!sessionActive || !value) {
                value = "-";
            }

            if (
                metric.id === "summaryRisk"
                && /^\d+$/.test(value)
            ) {
                value += "/100";
            }

            target.textContent = value;

        }

    }

    // ======================================
    // INITIALIZE NAVIGATION
    // ======================================

    for (const [name, element] of Object.entries(panels)) {

        if (!element) {
            console.warn(
                "Navigation: module not found:",
                name
            );
        }

    }

    for (const page of pages) {

        const primaryModule = page.show[0];

        if (
            !["overview", "live", "roi"].includes(page.id)
            && primaryModule
            && !panels[primaryModule]
        ) {
            navigationButtons.get(page.id).disabled = true;
        }

    }

    openPage("overview");

    setInterval(updateSummary, 1000);

})();
