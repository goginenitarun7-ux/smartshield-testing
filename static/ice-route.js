// Phase 04C: report actual selected candidate pairs; never display IPs or credentials.
(() => {
    const panel = $("bandwidth")?.closest(".panel");
    if (!panel) return;
    const info = document.createElement("div");
    info.style.cssText = "margin-top:14px;border-top:1px solid #223249;padding-top:12px;font-size:12px;white-space:pre-line;line-height:1.6";
    panel.appendChild(info);
    const gathered = new WeakMap();
    const originalCreate = createPeer;
    createPeer = function(id) {
        const peer = originalCreate(id);
        const types = new Set();
        gathered.set(peer.pc, types);
        peer.pc.addEventListener("icecandidate", e => {
            if (e.candidate?.type) types.add(e.candidate.type);
        });
        return peer;
    };
    let busy = false;
    function configLabel(config) {
        const urls = (config?.iceServers || []).flatMap(x => x.urls || []);
        const stun = urls.some(x => /^stuns?:/.test(x));
        const turn = urls.some(x => /^turns?:/.test(x));
        return `STUN: ${stun ? "Configured" : "Not configured"} | TURN: ${turn ? "Configured" : "Not configured"}\nICE policy: ${config?.iceTransportPolicy || "all"}`;
    }
    async function refresh() {
        if (busy) return;
        const session = currentSession;
        if (!session) { info.textContent = "ICE route: waiting for session"; return; }
        busy = true;
        try {
            const lines = [configLabel(session.ice_config)];
            for (const [id, peer] of [...peers]) {
                const name = session.participants?.find(p => p.id === id)?.name || "Peer";
                const stats = await peer.pc.getStats();
                if (currentSession !== session || peers.get(id) !== peer) return;
                const types = gathered.get(peer.pc) || new Set();
                for (const s of stats.values()) if (s.type === "local-candidate" && s.candidateType) types.add(s.candidateType);
                const transport = [...stats.values()].find(s => s.type === "transport" && s.selectedCandidatePairId);
                const pair = transport && stats.get(transport.selectedCandidatePairId);
                const local = pair && stats.get(pair.localCandidateId);
                const remote = pair && stats.get(pair.remoteCandidateId);
                let route = "Not reported / not selected";
                if (local?.candidateType && remote?.candidateType) {
                    route = [local.candidateType, remote.candidateType].includes("relay") ? "TURN relayed" : "Direct (no TURN candidate)";
                }
                lines.push(`${name}: ${route}\nSelected: ${local?.candidateType || "—"} → ${remote?.candidateType || "—"}\nLocal candidates seen: ${[...types].sort().join(", ") || "—"}\nICE gathering: ${peer.pc.iceGatheringState}`);
            }
            if (currentSession === session) info.textContent = lines.join("\n\n");
        } catch (error) {
            if (currentSession === session) info.textContent = configLabel(session.ice_config) + "\nICE statistics unavailable";
        } finally { busy = false; }
    }
    setInterval(refresh, 1000);
    refresh();
})();
