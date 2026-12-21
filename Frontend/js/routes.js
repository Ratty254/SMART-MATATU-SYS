const routesTableBody = document.getElementById(
    "routes-table-body"
);

const totalRoutesElement = document.getElementById(
    "total-routes"
);

const pendingRoutesElement = document.getElementById(
    "pending-routes"
);

const approvedRoutesElement = document.getElementById(
    "approved-routes"
);

const rejectedRoutesElement = document.getElementById(
    "rejected-routes"
);

const routeSearchInput = document.getElementById(
    "route-search"
);

const verificationFilter = document.getElementById(
    "verification-filter"
);

const saccoFilterSelect = document.getElementById(
    "sacco-filter"
);

const refreshRoutesButton = document.getElementById(
    "refresh-routes-button"
);

const routesMessageElement = document.getElementById(
    "routes-message"
);

const routesLastUpdatedElement = document.getElementById(
    "routes-last-updated"
);

const DEFAULT_AVATAR_URL = "../assets/default-avatar.png";

let registeredRoutes = [];
let routeStagesMap = {};
let isLoadingRoutes = false;
let isUpdatingRoute = false;

const currentRouteUser = window.SmartMatatuAPI
    ? window.SmartMatatuAPI.getCurrentUser()
    : null;

const isRouteAdministrator = Boolean(
    currentRouteUser && currentRouteUser.role === "admin"
);

function escapeRouteHTML(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

function getSafeAvatarUrl(value) {
    const raw = String(value || "").trim();
    if (!raw) {
        return "";
    }
    if (
        /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(raw) ||
        /^https?:\/\//i.test(raw) ||
        raw.startsWith("/") ||
        raw.startsWith("../")
    ) {
        return raw;
    }
    return "";
}

function showRoutesMessage(message, type = "info") {
    if (!routesMessageElement) {
        console.warn(message);
        return;
    }

    routesMessageElement.textContent = message;
    routesMessageElement.className = `auth-message ${type}`;
    routesMessageElement.style.display = "block";
}

function clearRoutesMessage() {
    if (!routesMessageElement) {
        return;
    }

    routesMessageElement.textContent = "";
    routesMessageElement.className = "auth-message";
    routesMessageElement.style.display = "none";
}

function getVerificationStatus(route) {
    return String(
        route.verification_status || "pending"
    ).trim().toLowerCase();
}

function getRouteStatus(route) {
    return String(
        route.status || "unknown"
    ).trim().toLowerCase();
}

function getSaccoKey(route) {
    return String(route.sacco_code || route.sacco_name || "").trim();
}

function populateSaccoFilter() {
    if (!saccoFilterSelect) {
        return;
    }

    const previousValue = saccoFilterSelect.value;
    const saccoMap = new Map();

    registeredRoutes.forEach(route => {
        const key = getSaccoKey(route);
        if (!key) {
            return;
        }
        const label = route.sacco_name && route.sacco_code
            ? `${route.sacco_code} — ${route.sacco_name}`
            : (route.sacco_name || route.sacco_code);
        saccoMap.set(key.toLowerCase(), { value: key, label });
    });

    const options = ['<option value="all">All SACCOs / Fleets</option>'];
    [...saccoMap.values()]
        .sort((a, b) => a.label.localeCompare(b.label))
        .forEach(item => {
            options.push(
                `<option value="${escapeRouteHTML(item.value)}">${escapeRouteHTML(item.label)}</option>`
            );
        });

    saccoFilterSelect.innerHTML = options.join("");
    if (previousValue && [...saccoFilterSelect.options].some(opt => opt.value === previousValue)) {
        saccoFilterSelect.value = previousValue;
    }
}

function updateRouteStatistics() {
    const total = registeredRoutes.length;

    const pending = registeredRoutes.filter(route =>
        getVerificationStatus(route) === "pending"
    ).length;

    const approved = registeredRoutes.filter(route =>
        getVerificationStatus(route) === "approved"
    ).length;

    const rejected = registeredRoutes.filter(route =>
        getVerificationStatus(route) === "rejected"
    ).length;

    if (totalRoutesElement) {
        totalRoutesElement.textContent = total;
    }

    if (pendingRoutesElement) {
        pendingRoutesElement.textContent = pending;
    }

    if (approvedRoutesElement) {
        approvedRoutesElement.textContent = approved;
    }

    if (rejectedRoutesElement) {
        rejectedRoutesElement.textContent = rejected;
    }
}

function getVerificationBadge(status) {
    const normalizedStatus = String(status).toLowerCase();

    const badgeStyles = {
        pending: {
            label: "Pending",
            background: "#fff3cd",
            color: "#856404"
        },
        approved: {
            label: "Approved",
            background: "#d4edda",
            color: "#155724"
        },
        rejected: {
            label: "Rejected",
            background: "#f8d7da",
            color: "#721c24"
        }
    };

    const badge = badgeStyles[normalizedStatus] || {
        label: normalizedStatus || "Unknown",
        background: "#e2e3e5",
        color: "#383d41"
    };

    return `
        <span
            style="
                display: inline-block;
                padding: 6px 10px;
                border-radius: 20px;
                font-size: 12px;
                font-weight: 600;
                background: ${badge.background};
                color: ${badge.color};
                white-space: nowrap;
            "
        >
            ${escapeRouteHTML(badge.label)}
        </span>
    `;
}

function getRouteActions(route) {
    const status = getVerificationStatus(route);
    const routeId = escapeRouteHTML(route.id);

    const collectLink =
        getRouteStatus(route) === "active" && status === "approved"
            ? `<a href="fare-collection.html?routeId=${routeId}" class="btn btn-primary" style="padding: 6px 10px; font-size: 12px; text-decoration: none;">Collect Fare</a>`
            : "";

    if (!isRouteAdministrator) {
        return `
            <div style="display: flex; flex-direction: column; gap: 6px; min-width: 140px;">
                ${collectLink || '<span style="color: #777; font-size: 13px;">Awaiting approval</span>'}
            </div>
        `;
    }

    if (status === "pending") {
        return `
            <div
                style="
                    display: flex;
                    gap: 7px;
                    flex-wrap: wrap;
                    min-width: 150px;
                "
            >
                <button
                    type="button"
                    class="btn btn-primary route-action-button"
                    data-action="approve"
                    data-route-id="${routeId}"
                    style="
                        padding: 7px 11px;
                        font-size: 12px;
                    "
                >
                    Approve
                </button>

                <button
                    type="button"
                    class="route-action-button"
                    data-action="reject"
                    data-route-id="${routeId}"
                    style="
                        padding: 7px 11px;
                        font-size: 12px;
                        background: #dc3545;
                        color: white;
                        border: none;
                        border-radius: 5px;
                        cursor: pointer;
                    "
                >
                    Reject
                </button>
            </div>
        `;
    }

    if (status === "approved" || status === "rejected") {
        return `
            <div
                style="
                    display: flex;
                    flex-direction: column;
                    gap: 6px;
                    min-width: 150px;
                "
            >
                ${collectLink}

                <button
                    type="button"
                    class="route-action-button"
                    data-action="reset"
                    data-route-id="${routeId}"
                    style="
                        padding: 8px 11px;
                        font-size: 12px;
                        background: #6c757d;
                        color: white;
                        border: none;
                        border-radius: 5px;
                        cursor: pointer;
                    "
                >
                    ↻ Reset Verification
                </button>

                <small style="color: #777;">
                    Return route for review
                </small>
            </div>
        `;
    }

    return `
        <span style="color: #777; font-size: 13px;">
            No action available
        </span>
    `;
}

function renderStagesSummary(routeId) {
    const stages = routeStagesMap[routeId];
    if (!Array.isArray(stages) || stages.length === 0) {
        return '<small style="color: #777;">Stages loading...</small>';
    }

    const ordered = [...stages]
        .sort((a, b) => Number(a.stage_order) - Number(b.stage_order))
        .map(s => escapeRouteHTML(s.stop_name));

    return `<small style="color: #444;">${ordered.join(" → ")}</small>`;
}

function renderSaccoCell(route) {
    const saccoName = escapeRouteHTML(route.sacco_name || route.sacco_code || "N/A");
    const saccoCode = route.sacco_code && route.sacco_name
        ? `<div><small style="color: #666;">${escapeRouteHTML(route.sacco_code)}</small></div>`
        : "";
    const avatarUrl = getSafeAvatarUrl(route.sacco_avatar_url || route.avatar_url);

    const avatarMarkup = avatarUrl
        ? `<img src="${escapeRouteHTML(avatarUrl)}" alt="${saccoName}" style="width:24px;height:24px;border-radius:50%;object-fit:cover;flex-shrink:0;" onerror="this.src='${DEFAULT_AVATAR_URL}';">`
        : "";

    return `
        <div style="display:flex;align-items:center;gap:8px;">
            ${avatarMarkup}
            <div>
                <div>${saccoName}</div>
                ${saccoCode}
            </div>
        </div>
    `;
}

function renderRoutesTable() {
    if (!routesTableBody) {
        return;
    }

    const searchTerm = routeSearchInput
        ? routeSearchInput.value.trim().toLowerCase()
        : "";

    const selectedStatus = verificationFilter
        ? verificationFilter.value.toLowerCase()
        : "all";

    const selectedSacco = saccoFilterSelect
        ? saccoFilterSelect.value.trim().toLowerCase()
        : "all";

    let filteredRoutes = [...registeredRoutes];

    if (selectedStatus !== "all") {
        filteredRoutes = filteredRoutes.filter(route =>
            getVerificationStatus(route) === selectedStatus
        );
    }

    if (selectedSacco && selectedSacco !== "all") {
        filteredRoutes = filteredRoutes.filter(route =>
            getSaccoKey(route).toLowerCase() === selectedSacco
        );
    }

    if (searchTerm) {
        filteredRoutes = filteredRoutes.filter(route => {
            const searchableValues = [
                route.route_code,
                route.route_name,
                route.origin,
                route.destination,
                route.sacco_name,
                route.sacco_code
            ];

            return searchableValues.some(value =>
                String(value || "")
                    .toLowerCase()
                    .includes(searchTerm)
            );
        });
    }

    if (filteredRoutes.length === 0) {
        routesTableBody.innerHTML = `
            <tr>
                <td colspan="8" style="text-align: center; padding: 25px;">
                    No routes match your search or selected filter.
                </td>
            </tr>
        `;
        return;
    }

    routesTableBody.innerHTML = filteredRoutes.map(route => {
        const routeCode = escapeRouteHTML(route.route_code || "N/A");
        const routeName = escapeRouteHTML(route.route_name || "Unnamed Route");
        const origin = escapeRouteHTML(route.origin || "N/A");
        const destination = escapeRouteHTML(route.destination || "N/A");
        const routeStatus = escapeRouteHTML(getRouteStatus(route));
        const verificationStatus = getVerificationStatus(route);

        return `
            <tr>
                <td>
                    <strong>${routeCode}</strong>
                </td>

                <td>
                    <div>${routeName}</div>
                    ${renderStagesSummary(route.id)}
                </td>

                <td>
                    ${origin}
                </td>

                <td>
                    ${destination}
                </td>

                <td>
                    ${renderSaccoCell(route)}
                </td>

                <td>
                    ${routeStatus}
                </td>

                <td>
                    ${getVerificationBadge(verificationStatus)}
                </td>

                <td>
                    ${getRouteActions(route)}
                </td>
            </tr>
        `;
    }).join("");
}

async function loadStagesForRoutes(routes) {
    routeStagesMap = {};
    await Promise.all(
        routes.map(async route => {
            try {
                const stages = await window.SmartMatatuAPI.getRouteStages(route.id);
                routeStagesMap[route.id] = Array.isArray(stages) ? stages : [];
            } catch (err) {
                routeStagesMap[route.id] = [];
            }
        })
    );
}

async function loadRoutes() {
    if (isLoadingRoutes) {
        return false;
    }

    isLoadingRoutes = true;
    clearRoutesMessage();

    if (routesTableBody) {
        routesTableBody.innerHTML = `
            <tr>
                <td colspan="8" style="text-align: center; padding: 25px;">
                    Loading registered routes...
                </td>
            </tr>
        `;
    }

    if (refreshRoutesButton) {
        refreshRoutesButton.disabled = true;
        refreshRoutesButton.textContent = "Loading...";
    }

    try {
        const routes = await window.SmartMatatuAPI.getRoutes();
        registeredRoutes = Array.isArray(routes) ? routes : [];

        populateSaccoFilter();
        updateRouteStatistics();
        renderRoutesTable();

        await loadStagesForRoutes(registeredRoutes);
        renderRoutesTable();

        if (routesLastUpdatedElement) {
            routesLastUpdatedElement.textContent =
                `Last updated: ${new Date().toLocaleString("en-KE")}`;
        }

        return true;
    } catch (error) {
        console.error("Unable to load routes:", error);

        if (routesTableBody) {
            routesTableBody.innerHTML = `
                <tr>
                    <td colspan="8" style="text-align: center; padding: 25px;">
                        Unable to load routes. Please refresh and try again.
                    </td>
                </tr>
            `;
        }

        showRoutesMessage(
            error.message || "Unable to retrieve registered routes.",
            "error"
        );

        return false;
    } finally {
        isLoadingRoutes = false;

        if (refreshRoutesButton) {
            refreshRoutesButton.disabled = false;
            refreshRoutesButton.textContent = "↻ Refresh Routes";
        }
    }
}

async function handleRouteVerification(routeId, decision) {
    if (!isRouteAdministrator) {
        showRoutesMessage(
            "Only administrators can approve, reject or reset route verification.",
            "error"
        );
        return;
    }

    if (isUpdatingRoute) {
        return;
    }

    const allowedDecisions = ["approved", "rejected", "pending"];
    if (!allowedDecisions.includes(decision)) {
        showRoutesMessage("Invalid route verification action.", "error");
        return;
    }

    const route = registeredRoutes.find(item => String(item.id) === String(routeId));
    if (!route) {
        showRoutesMessage(
            "The selected route could not be found. Refresh the page and try again.",
            "error"
        );
        return;
    }

    const currentStatus = getVerificationStatus(route);

    if ((decision === "approved" || decision === "rejected") && currentStatus !== "pending") {
        showRoutesMessage("Only pending routes can be approved or rejected.", "info");
        return;
    }

    if (decision === "pending" && !["approved", "rejected"].includes(currentStatus)) {
        showRoutesMessage("Only approved or rejected routes can be reset.", "info");
        return;
    }

    const routeName = route.route_name || route.route_code;
    let actionText = "";
    let confirmationDetails = "";

    if (decision === "approved") {
        actionText = "approve";
        confirmationDetails = "The route will become eligible for fare collection.";
    } else if (decision === "rejected") {
        actionText = "reject";
        confirmationDetails = "The route will remain unavailable for fare collection.";
    } else {
        actionText = "reset verification for";
        confirmationDetails =
            "The route will return to PENDING status and become unavailable for new route-based fare transactions until an administrator approves it again.";
    }

    const confirmation = confirm(
        `Are you sure you want to ${actionText} this route?\n\n` +
        `Route: ${routeName}\n` +
        `Route Code: ${route.route_code || "N/A"}\n` +
        `SACCO: ${route.sacco_name || "N/A"}\n` +
        `Current Verification: ${currentStatus.toUpperCase()}\n\n` +
        confirmationDetails
    );

    if (!confirmation) {
        return;
    }

    isUpdatingRoute = true;
    clearRoutesMessage();

    const actionButtons = routesTableBody.querySelectorAll(".route-action-button");
    actionButtons.forEach(button => {
        button.disabled = true;
    });

    try {
        const response = await window.SmartMatatuAPI.updateRouteVerification(routeId, decision);
        await loadRoutes();

        const successMessage = response?.message ||
            (decision === "pending"
                ? "Route verification reset successfully. It is now pending review."
                : `Route ${routeName} successfully ${decision}.`);

        showRoutesMessage(successMessage, "success");
    } catch (error) {
        console.error("Route verification failed:", error);
        showRoutesMessage(
            error.message || `Unable to ${actionText} this route.`,
            "error"
        );
    } finally {
        isUpdatingRoute = false;

        if (routesTableBody) {
            const currentActionButtons = routesTableBody.querySelectorAll(".route-action-button");
            currentActionButtons.forEach(button => {
                button.disabled = false;
            });
        }
    }
}

if (routesTableBody) {
    routesTableBody.addEventListener("click", async event => {
        if (!isRouteAdministrator) {
            return;
        }

        const button = event.target.closest(".route-action-button");
        if (!button || button.disabled) {
            return;
        }

        const routeId = button.dataset.routeId;
        const action = button.dataset.action;

        if (!routeId) {
            return;
        }

        if (action === "approve") {
            await handleRouteVerification(routeId, "approved");
        } else if (action === "reject") {
            await handleRouteVerification(routeId, "rejected");
        } else if (action === "reset") {
            await handleRouteVerification(routeId, "pending");
        }
    });
}

if (routeSearchInput) {
    routeSearchInput.addEventListener("input", () => {
        renderRoutesTable();
    });
}

if (verificationFilter) {
    verificationFilter.addEventListener("change", () => {
        renderRoutesTable();
    });
}

if (saccoFilterSelect) {
    saccoFilterSelect.addEventListener("change", () => {
        renderRoutesTable();
    });
}

if (refreshRoutesButton) {
    refreshRoutesButton.addEventListener("click", () => {
        loadRoutes();
    });
}

document.addEventListener("DOMContentLoaded", () => {
    console.log("Smart Matatu Route Management module initialized.");

    if (!window.SmartMatatuAPI) {
        console.error("Smart Matatu API module is unavailable.");
        showRoutesMessage(
            "The API module failed to load. Check your script paths.",
            "error"
        );
        return;
    }

    if (!isRouteAdministrator) {
        const pageHeading = document.querySelector(".dashboard-intro h2");
        const pageDescription = document.querySelector(".dashboard-intro p");
        const responsibilityHeading = document.querySelector(".revenue-summary h2");
        const responsibilityDescription = document.querySelector(".revenue-summary .section-heading p");
        const tableDescription = document.querySelector(".recent-transactions .section-heading p");
        const actionsHeading = document.querySelector(".recent-transactions thead th:last-child");

        if (pageHeading) {
            pageHeading.textContent = "Route Directory & Stages";
        }
        if (pageDescription) {
            pageDescription.textContent = "View registered routes and stage sequences (Nyeri Town → Kamakwa → Kiganjo → Chaka), then proceed to Fare Collection.";
        }
        if (responsibilityHeading) {
            responsibilityHeading.textContent = "Conductor Fare Collection Access";
        }
        if (responsibilityDescription) {
            responsibilityDescription.textContent = "Conductors can open Fare Collection on approved active routes, set condition-based trip fares, and accept M-Pesa, Cash, or USSD.";
        }
        if (tableDescription) {
            tableDescription.textContent = "Approved active routes include a direct link to Fare Collection.";
        }
        if (actionsHeading) {
            actionsHeading.textContent = "Fare Collection";
        }
    }

    loadRoutes();
});
