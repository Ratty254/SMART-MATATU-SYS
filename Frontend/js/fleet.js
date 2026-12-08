"use strict";

(function () {
    const API = window.SmartMatatuAPI;

    let allRoutes = [];
    let allConductors = [];
    let allVehicles = [];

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
        const routeSelect = document.getElementById("routeSelect");
        const conductorSelect = document.getElementById("conductorSelect");
        const filterRouteSelect = document.getElementById("filterRouteSelect");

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

        if (saccoSelect && saccoSelect.options.length === 0) {
            const currentUser = API && typeof API.getCurrentUser === "function"
                ? API.getCurrentUser()
                : null;
            const defaultSaccoId = currentUser?.sacco_id || 1;
            const defaultSaccoName = currentUser?.sacco_name || "Default SACCO";
            saccoSelect.innerHTML = `<option value="${defaultSaccoId}">${defaultSaccoName}</option>`;
        }
    }

    function renderVehiclesTable() {
        const tbody = document.getElementById("vehiclesBody");
        if (!tbody) return;

        const filterRouteId = document.getElementById("filterRouteSelect")?.value || "";
        const filtered = filterRouteId
            ? allVehicles.filter(v => String(v.assigned_route_id) === String(filterRouteId))
            : allVehicles;

        if (!filtered.length) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="6" class="empty-state">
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
        const [routesRes, vehiclesRes, usersRes] = await Promise.all([
            apiFetch("/api/routes").catch(() => ({ routes: [] })),
            apiFetch("/api/vehicles").catch(() => ({ vehicles: [] })),
            apiFetch("/api/users").catch(() => ({ users: [] }))
        ]);

        allRoutes = Array.isArray(routesRes.routes)
            ? routesRes.routes
            : Array.isArray(routesRes)
                ? routesRes
                : [];

        allVehicles = Array.isArray(vehiclesRes.vehicles)
            ? vehiclesRes.vehicles
            : Array.isArray(vehiclesRes)
                ? vehiclesRes
                : [];

        const rawUsers = Array.isArray(usersRes.users)
            ? usersRes.users
            : Array.isArray(usersRes)
                ? usersRes
                : [];

        // Prioritize conductors, or show all active staff if no explicit conductor role exists yet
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

        document.getElementById("filterRouteSelect")?.addEventListener("change", renderVehiclesTable);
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