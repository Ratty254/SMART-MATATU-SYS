"use strict";

(function () {
    const API = window.SmartMatatuAPI;

    const DEFAULT_FLEET_CODES = [
        "NYK-01",
        "NYK-02",
        "NYK-03",
        "KRV-01",
        "KRV-02",
        "MTH-01"
    ];

    let allRoutes = [];
    let allConductors = [];
    let allVehicles = [];
    let allSaccos = [];

    function getAuthToken() {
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

    function authHeaders() {
        const token = getAuthToken();
        return {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {})
        };
    }

    function showAlert(message, type = "success") {
        const box = document.getElementById("alertBox");
        if (!box) return;

        if (API && typeof API.showMessage === "function") {
            API.showMessage(box, message, type);
            return;
        }

        box.textContent = message;
        box.style.display = "block";
        box.style.padding = "12px 14px";
        box.style.marginBottom = "16px";
        box.style.borderRadius = "8px";
        box.style.color = type === "error" ? "#b42323" : "#16864b";
        box.style.background =
            type === "error" ? "#fdecec" : "#e8f7ee";
    }

    async function apiFetch(url, options = {}) {
        const res = await fetch(url, {
            ...options,
            headers: {
                ...authHeaders(),
                ...(options.headers || {})
            }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            throw new Error(data.message || `Request failed (${res.status}).`);
        }
        return data;
    }

    function normalizeList(payload, keys = []) {
        if (Array.isArray(payload)) return payload;
        for (const key of keys) {
            if (payload && Array.isArray(payload[key])) {
                return payload[key];
            }
        }
        return [];
    }

    function collectSaccos(saccosRes, vehicles) {
        const fromApi = normalizeList(saccosRes, ["saccos", "data"]);
        const map = new Map();

        fromApi.forEach(s => {
            if (s && s.id != null) {
                map.set(String(s.id), {
                    id: s.id,
                    name: s.name || s.sacco_name || `SACCO #${s.id}`
                });
            }
        });

        vehicles.forEach(v => {
            if (v.sacco_id != null) {
                const key = String(v.sacco_id);
                if (!map.has(key)) {
                    map.set(key, {
                        id: v.sacco_id,
                        name: v.sacco_name || `SACCO #${v.sacco_id}`
                    });
                }
            }
        });

        const currentUser = API && typeof API.getCurrentUser === "function"
            ? API.getCurrentUser()
            : null;
        if (currentUser?.sacco_id != null) {
            const key = String(currentUser.sacco_id);
            if (!map.has(key)) {
                map.set(key, {
                    id: currentUser.sacco_id,
                    name: currentUser.sacco_name || `SACCO #${currentUser.sacco_id}`
                });
            }
        }

        if (map.size === 0) {
            map.set("1", { id: 1, name: "Default SACCO" });
        }

        return Array.from(map.values());
    }

    function collectFleetCodes(routes, vehicles) {
        const codes = new Set(DEFAULT_FLEET_CODES);

        routes.forEach(r => {
            if (r.fleet_code) codes.add(String(r.fleet_code).trim());
            if (r.route_code) codes.add(String(r.route_code).trim());
        });

        vehicles.forEach(v => {
            if (v.fleet_code) codes.add(String(v.fleet_code).trim());
        });

        return Array.from(codes).filter(Boolean).sort();
    }

    function buildRouteOptions(selectedId = "", emptyLabel = "— Unassigned —") {
        const options = [`<option value="">${emptyLabel}</option>`];
        allRoutes.forEach(route => {
            const isSelected = String(route.id) === String(selectedId) ? "selected" : "";
            const label = route.route_code
                ? `${route.route_name} (${route.route_code})`
                : route.route_name;
            options.push(`<option value="${route.id}" ${isSelected}>${label}</option>`);
        });
        return options.join("");
    }

    function buildConductorOptions(selectedId = "", currentVehicleId = null) {
        const assignedMap = new Map();
        allVehicles.forEach(v => {
            if (v.assigned_conductor_id && String(v.id) !== String(currentVehicleId)) {
                assignedMap.set(String(v.assigned_conductor_id), v.plate_number);
            }
        });

        const options = [`<option value="">— Unassigned —</option>`];
        allConductors.forEach(user => {
            const isSelected = String(user.id) === String(selectedId) ? "selected" : "";
            const assignedPlate = assignedMap.get(String(user.id));
            const displayName = user.full_name || user.username || user.name || `User #${user.id}`;
            const suffix = assignedPlate ? ` (Assigned: ${assignedPlate})` : " (Available)";
            options.push(`<option value="${user.id}" ${isSelected}>${displayName}${suffix}</option>`);
        });
        return options.join("");
    }

    function populateFormDropdowns() {
        const saccoSelect = document.getElementById("saccoSelect");
        const fleetCodeSelect = document.getElementById("fleetCode");
        const routeSelect = document.getElementById("routeSelect");
        const conductorSelect = document.getElementById("conductorSelect");
        const filterRouteSelect = document.getElementById("filterRouteSelect");
        const filterSaccoSelect = document.getElementById("filterSaccoSelect");
        const filterFleetCodeSelect = document.getElementById("filterFleetCodeSelect");

        if (saccoSelect) {
            const currentSacco = saccoSelect.value || String(allSaccos[0]?.id || "");
            saccoSelect.innerHTML = [
                `<option value="">— Select SACCO —</option>`,
                ...allSaccos.map(s =>
                    `<option value="${s.id}" ${String(s.id) === currentSacco ? "selected" : ""}>${s.name}</option>`
                )
            ].join("");
        }

        const fleetCodes = collectFleetCodes(allRoutes, allVehicles);

        if (fleetCodeSelect) {
            const currentCode = fleetCodeSelect.value;
            fleetCodeSelect.innerHTML = [
                `<option value="">— Select Fleet Code —</option>`,
                ...fleetCodes.map(code =>
                    `<option value="${code}" ${code === currentCode ? "selected" : ""}>${code}</option>`
                )
            ].join("");
        }

        if (filterSaccoSelect) {
            const currentFilterSacco = filterSaccoSelect.value;
            filterSaccoSelect.innerHTML = [
                `<option value="">All SACCOs</option>`,
                ...allSaccos.map(s =>
                    `<option value="${s.id}" ${String(s.id) === currentFilterSacco ? "selected" : ""}>${s.name}</option>`
                )
            ].join("");
        }

        if (filterFleetCodeSelect) {
            const currentFilterCode = filterFleetCodeSelect.value;
            filterFleetCodeSelect.innerHTML = [
                `<option value="">All Fleet Codes</option>`,
                ...fleetCodes.map(code =>
                    `<option value="${code}" ${code === currentFilterCode ? "selected" : ""}>${code}</option>`
                )
            ].join("");
        }

        if (routeSelect) {
            routeSelect.innerHTML = buildRouteOptions("", "— Unassigned —");
        }

        if (filterRouteSelect) {
            const currentFilter = filterRouteSelect.value;
            filterRouteSelect.innerHTML = buildRouteOptions(currentFilter, "All Routes");
        }

        if (conductorSelect) {
            conductorSelect.innerHTML = buildConductorOptions("");
        }
    }

    function getSaccoLabel(vehicle) {
        if (vehicle.sacco_name) return vehicle.sacco_name;
        const found = allSaccos.find(s => String(s.id) === String(vehicle.sacco_id));
        return found ? found.name : (vehicle.sacco_id ? `SACCO #${vehicle.sacco_id}` : "—");
    }

    function renderVehiclesTable() {
        const tbody = document.getElementById("vehiclesBody");
        if (!tbody) return;

        const filterRouteId = document.getElementById("filterRouteSelect")?.value || "";
        const filterSaccoId = document.getElementById("filterSaccoSelect")?.value || "";
        const filterFleetCode = document.getElementById("filterFleetCodeSelect")?.value || "";

        const filtered = allVehicles.filter(v => {
            if (filterRouteId && String(v.assigned_route_id) !== String(filterRouteId)) {
                return false;
            }
            if (filterSaccoId && String(v.sacco_id) !== String(filterSaccoId)) {
                return false;
            }
            if (filterFleetCode && String(v.fleet_code || "") !== filterFleetCode) {
                return false;
            }
            return true;
        });

        if (!filtered.length) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="7" class="empty-state">
                        No vehicles found for the selected filter.
                    </td>
                </tr>
            `;
            return;
        }

        tbody.innerHTML = filtered
            .map(vehicle => {
                const statusClass =
                    vehicle.status === "active"
                        ? "status-active"
                        : vehicle.status === "maintenance"
                            ? "status-pending"
                            : "status-failed";

                return `
                    <tr data-vehicle-id="${vehicle.id}">
                        <td>
                            <strong>${vehicle.plate_number}</strong>
                            ${vehicle.fleet_code ? `<br><small>${vehicle.fleet_code}</small>` : ""}
                        </td>
                        <td>${getSaccoLabel(vehicle)}</td>
                        <td>${vehicle.assigned_route_name || "Unassigned"}</td>
                        <td>
                            <select class="row-conductor-select" data-id="${vehicle.id}">
                                ${buildConductorOptions(vehicle.assigned_conductor_id || "", vehicle.id)}
                            </select>
                        </td>
                        <td>${vehicle.seat_capacity || 14}</td>
                        <td>
                            <span class="status-badge ${statusClass}">
                                ${vehicle.status || "active"}
                            </span>
                        </td>
                        <td>
                            <select class="row-route-select" data-id="${vehicle.id}">
                                ${buildRouteOptions(vehicle.assigned_route_id || "", "— Unassigned —")}
                            </select>
                        </td>
                    </tr>
                `;
            })
            .join("");

        tbody.querySelectorAll(".row-route-select").forEach(select => {
            select.addEventListener("change", async e => {
                const vehicleId = e.target.getAttribute("data-id");
                const newRouteId = e.target.value ? Number(e.target.value) : null;
                await updateVehicleAssignment(vehicleId, { assigned_route_id: newRouteId });
            });
        });

        tbody.querySelectorAll(".row-conductor-select").forEach(select => {
            select.addEventListener("change", async e => {
                const vehicleId = e.target.getAttribute("data-id");
                const newConductorId = e.target.value ? Number(e.target.value) : null;
                await updateVehicleAssignment(vehicleId, { assigned_conductor_id: newConductorId });
            });
        });
    }

    async function updateVehicleAssignment(vehicleId, payload) {
        try {
            await apiFetch(`/api/vehicles/${vehicleId}`, {
                method: "PUT",
                body: JSON.stringify(payload)
            });
            showAlert("Vehicle assignment updated.");
            await loadFleetData();
        } catch (err) {
            showAlert(err.message, "error");
        }
    }

    async function loadFleetData() {
        const [routesRes, vehiclesRes, usersRes, saccosRes] = await Promise.all([
            apiFetch("/api/routes").catch(() => ({ routes: [] })),
            apiFetch("/api/vehicles").catch(() => ({ vehicles: [] })),
            apiFetch("/api/users").catch(() => ({ users: [] })),
            apiFetch("/api/saccos").catch(() => ({ saccos: [] }))
        ]);

        allRoutes = normalizeList(routesRes, ["routes", "data"]);
        allVehicles = normalizeList(vehiclesRes, ["vehicles", "data"]);
        const rawUsers = normalizeList(usersRes, ["users", "data"]);
        allSaccos = collectSaccos(saccosRes, allVehicles);

        const conductorsOnly = rawUsers.filter(
            u => String(u.role || "").toLowerCase() === "conductor"
        );
        allConductors = conductorsOnly.length ? conductorsOnly : rawUsers;

        populateFormDropdowns();
        renderVehiclesTable();
    }

    function bindEvents() {
        document.getElementById("vehicleForm")?.addEventListener("submit", async e => {
            e.preventDefault();
            try {
                await apiFetch("/api/vehicles", {
                    method: "POST",
                    body: JSON.stringify({
                        plate_number: document.getElementById("plateNumber").value.trim().toUpperCase(),
                        fleet_code: document.getElementById("fleetCode").value.trim() || null,
                        sacco_id: Number(document.getElementById("saccoSelect").value || 1),
                        assigned_route_id: document.getElementById("routeSelect").value
                            ? Number(document.getElementById("routeSelect").value)
                            : null,
                        assigned_conductor_id: document.getElementById("conductorSelect").value
                            ? Number(document.getElementById("conductorSelect").value)
                            : null,
                        model: document.getElementById("vehicleModel").value.trim() || null,
                        seat_capacity: Number(document.getElementById("seatCapacity").value || 14),
                        status: document.getElementById("vehicleStatus").value || "active"
                    })
                });
                e.target.reset();
                document.getElementById("seatCapacity").value = 14;
                showAlert("Vehicle registered and linked to route/conductor.");
                await loadFleetData();
            } catch (err) {
                showAlert(err.message, "error");
            }
        });

        ["filterRouteSelect", "filterSaccoSelect", "filterFleetCodeSelect"].forEach(id => {
            document.getElementById(id)?.addEventListener("change", renderVehiclesTable);
        });
    }

    async function init() {
        bindEvents();
        try {
            await loadFleetData();
        } catch (err) {
            showAlert(err.message, "error");
        }
    }

    document.addEventListener("DOMContentLoaded", init);
})();
