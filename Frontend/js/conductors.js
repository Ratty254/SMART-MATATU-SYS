"use strict";

(function () {
    const API = window.SmartMatatuAPI;

    const DAILY_TARGET_PER_TRIP = 450; // Fallback per-trip benchmark in KES

    let state = {
        user: null,
        routes: [],
        vehicles: [],
        users: [],
        transactions: [],
        records: []
    };

    function getToken() {
        if (API && typeof API.getAuthToken === "function") {
            return API.getAuthToken() || "";
        }
        return (
            localStorage.getItem("token") ||
            localStorage.getItem("authToken") ||
            sessionStorage.getItem("token") ||
            ""
        );
    }

    function getCurrentUserSafe() {
        if (API && typeof API.getCurrentUser === "function") {
            return API.getCurrentUser();
        }
        try {
            return JSON.parse(localStorage.getItem("user") || "null");
        } catch (_) {
            return null;
        }
    }

    function showAlert(message, type = "info") {
        const box = document.getElementById("performance-alert-box");
        if (!box) return;
        box.textContent = message;
        box.className = `message-box ${type}`;
        box.style.display = message ? "block" : "none";
    }

    function formatCurrency(amount) {
        const num = Number(amount) || 0;
        return `KES ${num.toLocaleString("en-KE", {
            minimumFractionDigits: 0,
            maximumFractionDigits: 0
        })}`;
    }

    function escapeHtml(value) {
        return String(value ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    async function fetchJson(url) {
        const token = getToken();
        const response = await fetch(url, {
            headers: {
                "Content-Type": "application/json",
                ...(token ? { Authorization: `Bearer ${token}` } : {})
            }
        });
        if (!response.ok) {
            throw new Error(`Failed to fetch ${url} (${response.status})`);
        }
        return response.json();
    }

    function normalizeArray(payload, keys = []) {
        if (Array.isArray(payload)) return payload;
        for (const key of keys) {
            if (payload && Array.isArray(payload[key])) {
                return payload[key];
            }
        }
        return [];
    }

    function isWithinPeriod(dateString, periodValue) {
        if (!periodValue || periodValue === "all") return true;
        if (!dateString) return true;
        const parsed = new Date(dateString);
        if (Number.isNaN(parsed.getTime())) return true;

        const now = new Date();
        const days = Number(periodValue) || 7;
        const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
        return parsed >= cutoff;
    }

    function buildFocusRecommendation(metrics) {
        const issues = [];

        if (metrics.attainmentPct < 75) {
            const shortfall = Math.max(0, Math.round(metrics.targetAmount - metrics.collectedAmount));
            issues.push({
                area: "Fare Collection Volume",
                detail: `Collected ${metrics.attainmentPct}% of target (${formatCurrency(shortfall)} below target). Focus on peak boarding windows and logging every passenger trip.`
            });
        }

        if (metrics.accuracyPct < 85) {
            issues.push({
                area: "Remittance & Reconciliation",
                detail: `${metrics.accuracyPct}% remittance match rate. Double-check cash vs. digital totals and close out shifts promptly.`
            });
        }

        if (metrics.tripCount < metrics.expectedTrips) {
            const missingTrips = Math.max(1, metrics.expectedTrips - metrics.tripCount);
            issues.push({
                area: "Shift & Trip Consistency",
                detail: `${metrics.tripCount} of ${metrics.expectedTrips} expected trips logged (${missingTrips} short). Maintain steady dispatch turnaround.`
            });
        }

        if (!issues.length) {
            return {
                primaryArea: "Maintain Pace & Mentor Crew",
                actionText: "Strong collection consistency and low variance. Keep current shift closeout discipline.",
                score: metrics.score
            };
        }

        issues.sort((a, b) => a.area.localeCompare(b.area));
        return {
            primaryArea: issues[0].area,
            actionText: issues[0].detail,
            allAreas: issues,
            score: metrics.score
        };
    }

    function computeConductorRecords() {
        const periodValue = document.getElementById("filter-period")?.value || "7";
        const routeFilter = document.getElementById("filter-route")?.value || "";
        const statusFilter = document.getElementById("filter-status")?.value || "";
        const searchTerm = (document.getElementById("filter-search")?.value || "").trim().toLowerCase();

        const routeMap = new Map();
        state.routes.forEach(r => {
            routeMap.set(String(r.id), r);
        });

        const vehicleByConductor = new Map();
        state.vehicles.forEach(v => {
            if (v.assigned_conductor_id) {
                vehicleByConductor.set(String(v.assigned_conductor_id), v);
            }
        });

        const filteredTx = state.transactions.filter(tx => {
            const txDate = tx.created_at || tx.timestamp || tx.date || tx.paid_at;
            return isWithinPeriod(txDate, periodValue);
        });

        // Identify conductors from users list, or fallback to conductors referenced in transactions/vehicles
        let conductorUsers = state.users.filter(
            u => String(u.role || "").toLowerCase() === "conductor"
        );

        if (!conductorUsers.length) {
            const seenIds = new Map();
            filteredTx.forEach(tx => {
                const id = tx.conductor_id || tx.created_by || tx.user_id;
                if (id && !seenIds.has(String(id))) {
                    seenIds.set(String(id), {
                        id,
                        full_name: tx.conductor_name || tx.conductor || `Conductor #${id}`,
                        role: "conductor"
                    });
                }
            });
            conductorUsers = Array.from(seenIds.values());
        }

        const periodDays = periodValue === "1" ? 1 : periodValue === "all" ? 30 : Number(periodValue) || 7;
        const expectedTripsBaseline = Math.max(4, periodDays * 4);

        let records = conductorUsers.map(user => {
            const conductorIdStr = String(user.id);
            const assignedVehicle = vehicleByConductor.get(conductorIdStr) || null;

            const routeId =
                assignedVehicle?.assigned_route_id ||
                assignedVehicle?.route_id ||
                user.route_id ||
                "";
            const routeObj = routeMap.get(String(routeId));
            const routeName =
                routeObj?.route_name ||
                assignedVehicle?.assigned_route_name ||
                "Unassigned Route";

            const conductorTx = filteredTx.filter(tx => {
                const txConductorId = tx.conductor_id || tx.created_by || tx.user_id;
                if (txConductorId && String(txConductorId) === conductorIdStr) return true;
                if (assignedVehicle && tx.vehicle_id && String(tx.vehicle_id) === String(assignedVehicle.id)) {
                    return true;
                }
                return false;
            });

            const collectedAmount = conductorTx.reduce((sum, tx) => {
                const status = String(tx.status || "paid").toLowerCase();
                if (status === "failed" || status === "reversed" || status === "cancelled") {
                    return sum;
                }
                return sum + (Number(tx.amount ?? tx.fare_amount ?? 0) || 0);
            }, 0);

            const tripCount = Math.max(
                conductorTx.length,
                conductorTx.length > 0 ? Math.ceil(conductorTx.length / 4) : 0
            );

            const expectedTrips = expectedTripsBaseline;
            const farePerTripTarget = Number(routeObj?.base_fare) > 0
                ? Number(routeObj.base_fare) * 12
                : DAILY_TARGET_PER_TRIP;

            const targetAmount = Math.max(farePerTripTarget, expectedTrips * (farePerTripTarget / 4));

            // Calculate discrepancy/variance from expected or flagged transactions
            const flaggedDiscrepancy = conductorTx.reduce((sum, tx) => {
                const diff = Number(tx.discrepancy ?? tx.variance ?? 0);
                return sum + (Number.isFinite(diff) ? Math.abs(diff) : 0);
            }, 0);

            const rawShortfall = Math.max(0, targetAmount - collectedAmount);
            const varianceAmount = Math.max(flaggedDiscrepancy, rawShortfall > 0 ? Math.round(rawShortfall * 0.25) : 0);

            const attainmentPct = targetAmount > 0
                ? Math.min(100, Math.round((collectedAmount / targetAmount) * 100))
                : 100;

            const accuracyPct = collectedAmount > 0
                ? Math.max(0, Math.min(100, Math.round(((collectedAmount - varianceAmount) / collectedAmount) * 100)))
                : 50;

            const tripScorePct = Math.min(100, Math.round((tripCount / expectedTrips) * 100));

            const score = Math.max(
                0,
                Math.min(
                    100,
                    Math.round(attainmentPct * 0.45 + accuracyPct * 0.35 + tripScorePct * 0.20)
                )
            );

            let tier = "on_track";
            let tierLabel = "On Track";
            if (score < 75) {
                tier = "needs_effort";
                tierLabel = "Needs Effort";
            } else if (score >= 90) {
                tier = "top";
                tierLabel = "Top Performer";
            }

            const recommendation = buildFocusRecommendation({
                attainmentPct,
                accuracyPct,
                tripCount,
                expectedTrips,
                targetAmount,
                collectedAmount,
                score
            });

            return {
                id: user.id,
                name: user.full_name || user.username || user.name || `Conductor #${user.id}`,
                vehiclePlate: assignedVehicle?.plate_number || "Unassigned",
                routeId: String(routeId || ""),
                routeName,
                tripCount,
                collectedAmount,
                targetAmount,
                gapAmount: Math.max(0, targetAmount - collectedAmount),
                varianceAmount,
                score,
                tier,
                tierLabel,
                focusArea: recommendation.primaryArea,
                actionText: recommendation.actionText
            };
        });

        // If the logged-in user is a conductor, scope strictly to their own record
        const role = String(state.user?.role || "").toLowerCase();
        if (role === "conductor" && state.user?.id != null) {
            records = records.filter(r => String(r.id) === String(state.user.id));
        }

        if (routeFilter) {
            records = records.filter(r => r.routeId === String(routeFilter));
        }

        if (statusFilter) {
            records = records.filter(r => r.tier === statusFilter);
        }

        if (searchTerm) {
            records = records.filter(r =>
                r.name.toLowerCase().includes(searchTerm) ||
                r.vehiclePlate.toLowerCase().includes(searchTerm) ||
                r.routeName.toLowerCase().includes(searchTerm)
            );
        }

        // Prioritize conductors who need the most effort first
        records.sort((a, b) => a.score - b.score || b.gapAmount - a.gapAmount);
        return records;
    }

    function renderKpis(records) {
        const avgScoreEl = document.getElementById("kpi-avg-score");
        const totalCollectedEl = document.getElementById("kpi-total-collected");
        const totalVarianceEl = document.getElementById("kpi-total-variance");
        const needsEffortEl = document.getElementById("kpi-needs-effort");
        const tableCountEl = document.getElementById("table-count-label");

        const count = records.length;
        const avgScore = count
            ? Math.round(records.reduce((sum, r) => sum + r.score, 0) / count)
            : 0;
        const totalCollected = records.reduce((sum, r) => sum + r.collectedAmount, 0);
        const totalVariance = records.reduce((sum, r) => sum + r.varianceAmount, 0);
        const needsEffortCount = records.filter(r => r.tier === "needs_effort").length;

        if (avgScoreEl) avgScoreEl.textContent = count ? `${avgScore}%` : "--";
        if (totalCollectedEl) totalCollectedEl.textContent = formatCurrency(totalCollected);
        if (totalVarianceEl) totalVarianceEl.textContent = formatCurrency(totalVariance);
        if (needsEffortEl) needsEffortEl.textContent = String(needsEffortCount);
        if (tableCountEl) {
            tableCountEl.textContent = `Showing ${count} ${count === 1 ? "conductor" : "conductors"}`;
        }
    }

    function renderEffortSpotlight(records) {
        const container = document.getElementById("effort-spotlight-list");
        if (!container) return;

        if (!records.length) {
            container.innerHTML = `
                <div class="revenue-method-card">
                    <span>No Conductor Data</span>
                    <strong>--</strong>
                </div>
            `;
            return;
        }

        const spotlight = records.slice(0, 4);
        container.innerHTML = spotlight
            .map(rec => `
                <div class="revenue-method-card">
                    <span>${escapeHtml(rec.name)} • ${escapeHtml(rec.focusArea)}</span>
                    <strong>${rec.score}% Score</strong>
                    <small style="color: var(--muted); font-size: 12px; line-height: 1.45;">
                        ${escapeHtml(rec.actionText)}
                    </small>
                </div>
            `)
            .join("");
    }

    function renderTable(records) {
        const tbody = document.getElementById("conductor-performance-body");
        if (!tbody) return;

        if (!records.length) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="8" class="empty-state">
                        No conductor performance records match the current filters.
                    </td>
                </tr>
            `;
            return;
        }

        tbody.innerHTML = records
            .map(rec => {
                const badgeClass =
                    rec.tier === "top"
                        ? "status-active"
                        : rec.tier === "needs_effort"
                            ? "status-failed"
                            : "status-pending";

                return `
                    <tr>
                        <td><strong>${escapeHtml(rec.name)}</strong></td>
                        <td>
                            ${escapeHtml(rec.vehiclePlate)}<br>
                            <small style="color: var(--muted);">${escapeHtml(rec.routeName)}</small>
                        </td>
                        <td>${rec.tripCount}</td>
                        <td><strong>${formatCurrency(rec.collectedAmount)}</strong></td>
                        <td>${rec.gapAmount > 0 ? formatCurrency(rec.gapAmount) : "On Target"}</td>
                        <td><strong>${rec.score}%</strong></td>
                        <td style="white-space: normal; min-width: 220px;">
                            <strong>${escapeHtml(rec.focusArea)}:</strong>
                            <span style="color: var(--muted);">${escapeHtml(rec.actionText)}</span>
                        </td>
                        <td>
                            <span class="status-badge ${badgeClass}">${escapeHtml(rec.tierLabel)}</span>
                        </td>
                    </tr>
                `;
            })
            .join("");
    }

    function populateRouteFilter() {
        const select = document.getElementById("filter-route");
        if (!select) return;
        const current = select.value;
        const options = [`<option value="">All Routes</option>`];
        state.routes.forEach(route => {
            const label = route.route_code
                ? `${route.route_name} (${route.route_code})`
                : route.route_name;
            options.push(`<option value="${escapeHtml(route.id)}">${escapeHtml(label)}</option>`);
        });
        select.innerHTML = options.join("");
        if (current) select.value = current;
    }

    function applyRoleContext() {
        state.user = getCurrentUserSafe();
        const role = String(state.user?.role || "").toLowerCase();
        const titleEl = document.getElementById("performance-intro-title");
        const subtitleEl = document.getElementById("performance-intro-subtitle");

        if (role === "conductor") {
            if (titleEl) titleEl.textContent = "My Performance & Effort Targets";
            if (subtitleEl) {
                subtitleEl.textContent =
                    "Review your trip collections, remittance accuracy, and where to put extra effort next.";
            }
        }
    }

    function refreshView() {
        const records = computeConductorRecords();
        state.records = records;
        renderKpis(records);
        renderEffortSpotlight(records);
        renderTable(records);
    }

    async function loadAllData() {
        showAlert("", "info");
        try {
            const [routesRes, vehiclesRes, usersRes, txRes] = await Promise.all([
                fetchJson("/api/routes").catch(() => ({ routes: [] })),
                fetchJson("/api/vehicles").catch(() => ({ vehicles: [] })),
                fetchJson("/api/users").catch(() => ({ users: [] })),
                fetchJson("/api/transactions").catch(() => ({ transactions: [] }))
            ]);

            state.routes = normalizeArray(routesRes, ["routes", "data"]);
            state.vehicles = normalizeArray(vehiclesRes, ["vehicles", "data"]);
            state.users = normalizeArray(usersRes, ["users", "data"]);
            state.transactions = normalizeArray(txRes, ["transactions", "data"]);

            populateRouteFilter();
            refreshView();
        } catch (err) {
            showAlert(err.message || "Unable to load conductor performance data.", "error");
            refreshView();
        }
    }

    function bindEvents() {
        ["filter-period", "filter-route", "filter-status"].forEach(id => {
            document.getElementById(id)?.addEventListener("change", refreshView);
        });
        document.getElementById("filter-search")?.addEventListener("input", refreshView);
        document.getElementById("refresh-performance-btn")?.addEventListener("click", loadAllData);
    }

    document.addEventListener("DOMContentLoaded", function () {
        applyRoleContext();
        bindEvents();
        loadAllData();
    });
})();