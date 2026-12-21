"use strict";

(function () {

    const API = window.SmartMatatuAPI;
    const AUTH = window.SmartMatatuAuth;

    const AVATAR_STORAGE_KEY = "smart_matatu_avatar_v1";
    const DEFAULT_AVATAR_URL = "../assets/default-avatar.png";

    // PAGE CONFIGURATION

    const PUBLIC_PAGES = [
        "login.html",
        "register.html",
        "forgot-password.html",
        "reset-password.html"
    ];

    const ADMIN_ONLY_PAGES = [
        "users.html"
    ];

    const PAGE_LINKS = {

        "dashboard.html": [
            "dashboard",
            "Dashboard"
        ],

        "fare-collection.html": [
            "fare-collection",
            "Fare Collection"
        ],

        "transactions.html": [
            "transactions",
            "Transactions"
        ],

        "notifications.html": [
            "notifications",
            "Notifications"
        ],

        "revenue-reports.html": [
            "revenue-reports",
            "Revenue Reports"
        ],

        "finance.html": [
            "finance",
            "Finance & Reports"
        ],

        "fleet.html": [
            "fleet",
            "Fleet & Routes"
        ],

        "routes.html": [
            "routes",
            "Route Management"
        ],

        "conductors.html": [
            "conductors",
            "Conductor Performance"
        ],

        "users.html": [
            "users",
            "User Management"
        ],

        "profile.html": [
            "profile",
            "My Profile"
        ]

    };

    // GREETING & AVATAR STATE

    let activeGreetingUsername = "System User";
    let greetingIntervalId = null;

    function getTimeGreeting(date = new Date()) {

        const hour = date.getHours();

        if (hour < 12) {
            return "Good morning";
        }

        if (hour < 17) {
            return "Good afternoon";
        }

        return "Good evening";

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

    function readCachedAvatar() {

        try {
            return localStorage.getItem(AVATAR_STORAGE_KEY) || "";
        } catch (_) {
            return "";
        }

    }

    function writeCachedAvatar(avatarUrl) {

        try {
            if (avatarUrl) {
                localStorage.setItem(AVATAR_STORAGE_KEY, avatarUrl);
            }
        } catch (_) {
            // Ignore storage quota errors
        }

    }

    function getUserInitials(name) {

        const cleaned = String(name || "SM").trim();

        if (!cleaned) {
            return "SM";
        }

        const parts = cleaned.split(/\s+/);

        if (parts.length >= 2) {
            return (parts[0][0] + parts[1][0]).toUpperCase();
        }

        return cleaned.slice(0, 2).toUpperCase();

    }

    function applyGreeting(username) {

        if (username) {
            activeGreetingUsername = String(username);
        }

        const greetingText = `${getTimeGreeting()},`;
        const topbarUser = document.querySelector(".topbar-user");

        if (topbarUser) {
            const labelSpan = topbarUser.querySelector("span");
            if (labelSpan) {
                labelSpan.textContent = greetingText;
            }
        }

        const usernameElements = [
            "current-user-name",
            "sidebar-user-name",
            "logged-in-username",
            "user-name"
        ];

        usernameElements.forEach(function (id) {
            const element = document.getElementById(id);
            if (element) {
                element.textContent = activeGreetingUsername;
            }
        });

    }

    function updateAvatar(avatarUrl, fallbackName) {

        const safeUrl = getSafeAvatarUrl(avatarUrl);
        const sidebarAvatar = document.querySelector(".sidebar-user .user-avatar");
        const initials = getUserInitials(fallbackName || activeGreetingUsername);

        if (safeUrl) {
            writeCachedAvatar(safeUrl);
        }

        if (sidebarAvatar) {
            if (safeUrl) {
                sidebarAvatar.innerHTML = "";
                const img = document.createElement("img");
                img.src = safeUrl;
                img.alt = `${fallbackName || activeGreetingUsername} avatar`;
                img.style.width = "100%";
                img.style.height = "100%";
                img.style.borderRadius = "50%";
                img.style.objectFit = "cover";
                img.onerror = function () {
                    sidebarAvatar.innerHTML = `<span>${initials}</span>`;
                };
                sidebarAvatar.appendChild(img);
            } else {
                sidebarAvatar.innerHTML = `<span>${initials}</span>`;
            }
        }

        const profilePreview = document.getElementById("profile-avatar-preview");
        if (profilePreview && safeUrl) {
            profilePreview.src = safeUrl;
            profilePreview.onerror = function () {
                profilePreview.src = DEFAULT_AVATAR_URL;
            };
        }

    }

    function startGreetingClock() {

        if (greetingIntervalId) {
            clearInterval(greetingIntervalId);
        }

        greetingIntervalId = setInterval(function () {
            applyGreeting(activeGreetingUsername);
        }, 60000);

    }

    // CURRENT PAGE

    function getCurrentPage() {

        const pathname = window.location.pathname;

        return pathname
            .substring(pathname.lastIndexOf("/") + 1)
            .toLowerCase();

    }

    // SESSION MANAGEMENT

    function getSession() {

        if (!API) {

            return {
                token: null,
                user: null
            };

        }

        return {

            token: API.getAuthToken(),

            user: API.getCurrentUser()

        };

    }

    function redirectToLogin() {

        window.location.replace("login.html");

    }

    function redirectToDashboard() {

        window.location.replace("dashboard.html");

    }

    // PAGE PROTECTION

    function protectPage() {

        const currentPage = getCurrentPage();

        // Allow public authentication pages.
        if (PUBLIC_PAGES.includes(currentPage)) {

            return true;

        }

        const session = getSession();

        // Require authentication.
        if (!session.token) {

            redirectToLogin();

            return false;

        }

        if (!session.user) {

            console.error(
                "Authenticated session found, but user information is missing."
            );

            redirectToLogin();

            return false;

        }

        // Restrict administrative pages.
        if (
            ADMIN_ONLY_PAGES.includes(currentPage) &&
            session.user.role !== "admin"
        ) {

            console.warn(
                "Access denied: administrator permissions are required."
            );

            redirectToDashboard();

            return false;

        }

        return true;

    }

    // USER INFORMATION

    function displayCurrentUser() {

        const session = getSession();

        const user = session.user;

        if (!user) {

            return;

        }

        const username =
            user.username ||
            user.name ||
            "System User";

        const role =
            user.role ||
            "User";

        activeGreetingUsername = username;

        const roleElements = [

            "current-user-role",
            "sidebar-user-role",
            "logged-in-user-role",
            "user-role"

        ];

        applyGreeting(username);

        roleElements.forEach(function (id) {

            const element = document.getElementById(id);

            if (element) {

                element.textContent = formatRole(role);

            }

        });

        const avatarUrl =
            getSafeAvatarUrl(user.avatar_url || user.avatarUrl) ||
            readCachedAvatar();

        updateAvatar(avatarUrl, username);

    }

    async function hydrateUserFromBackend() {

        const session = getSession();
        if (!session.token) {
            return;
        }

        try {
            let payload = null;

            if (API && typeof API.getMyProfile === "function") {
                payload = await API.getMyProfile();
            } else if (API && typeof API.apiRequest === "function") {
                payload = await API.apiRequest("/users/me", { method: "GET" });
            } else {
                const res = await fetch("/api/users/me", {
                    headers: { Authorization: `Bearer ${session.token}` }
                });
                if (!res.ok) {
                    return;
                }
                payload = await res.json();
            }

            const remoteUser =
                payload?.user ||
                payload?.profile ||
                payload?.data?.user ||
                payload;

            if (!remoteUser || typeof remoteUser !== "object") {
                return;
            }

            const mergedUser = {
                ...(session.user || {}),
                ...remoteUser
            };

            if (API && typeof API.setCurrentUser === "function") {
                API.setCurrentUser(mergedUser);
            }

            const displayName =
                mergedUser.username ||
                mergedUser.name ||
                activeGreetingUsername;

            applyGreeting(displayName);

            const roleElements = [
                "current-user-role",
                "sidebar-user-role",
                "logged-in-user-role",
                "user-role"
            ];

            if (mergedUser.role) {
                roleElements.forEach(function (id) {
                    const element = document.getElementById(id);
                    if (element) {
                        element.textContent = formatRole(mergedUser.role);
                    }
                });
            }

            const avatarUrl =
                getSafeAvatarUrl(mergedUser.avatar_url || mergedUser.avatarUrl) ||
                readCachedAvatar();

            updateAvatar(avatarUrl, displayName);
        } catch (_) {
            // Keep cached/session user values when offline or unreachable
        }

    }

    function formatRole(role) {

        return String(role)

            .replace(/_/g, " ")

            .replace(/\b\w/g, function (character) {

                return character.toUpperCase();

            });

    }

    // SIDEBAR POSITION HELPERS

    function getSidebarNavigation() {

        return document.querySelector(
            ".sidebar-navigation, .sidebar-nav"
        );

    }

    function findManagementHeading(navigation) {

        const headings = navigation.querySelectorAll(
            ".sidebar-heading, .sidebar-section-title"
        );

        let match = null;

        headings.forEach(function (heading) {

            if (
                heading.textContent.trim().toUpperCase() ===
                "MANAGEMENT"
            ) {

                match = heading;

            }

        });

        return match;

    }

    function ensurePosition(element, anchor, position) {

        if (!element || !anchor || !anchor.parentNode || element === anchor) {

            return;

        }

        if (position === "afterend" && element.previousElementSibling !== anchor) {

            anchor.insertAdjacentElement("afterend", element);

        } else if (position === "beforebegin" && element.nextElementSibling !== anchor) {

            anchor.insertAdjacentElement("beforebegin", element);

        }

    }

    // FINANCE & REPORTS NAVIGATION
    // FIXED POSITION: IMMEDIATELY AFTER REVENUE REPORTS

    function configureFinanceNavigation() {

        const navigation = getSidebarNavigation();

        if (!navigation) {

            return;

        }

        const session = getSession();
        const hasAuthenticatedUser = Boolean(session.user);

        let financeLink = navigation.querySelector(
            '[data-page="finance"], a[href="finance.html"]'
        );

        if (!financeLink) {

            financeLink = document.createElement("a");
            financeLink.href = "finance.html";
            financeLink.setAttribute("data-page", "finance");
            financeLink.id = "finance-navigation-link";

        }

        financeLink.innerHTML = `
            <span class="nav-icon" aria-hidden="true">$</span>
            <span class="nav-label">Finance &amp; Reports</span>
        `;

        const revenueReportsLink = navigation.querySelector(
            '[href="revenue-reports.html"], [data-page="revenue-reports"]'
        );

        if (revenueReportsLink) {

            ensurePosition(financeLink, revenueReportsLink, "afterend");

        } else if (!financeLink.parentElement) {

            navigation.appendChild(financeLink);

        }

        financeLink.style.display = hasAuthenticatedUser ? "" : "none";

    }

    // FLEET & ROUTES NAVIGATION
    // FIXED POSITION: IMMEDIATELY UNDER MANAGEMENT

    function configureFleetNavigation() {

        const navigation = getSidebarNavigation();

        if (!navigation) {

            return;

        }

        const session = getSession();
        const hasAuthenticatedUser = Boolean(session.user);

        let fleetLink = navigation.querySelector(
            '[data-page="fleet"], a[href="fleet.html"]'
        );

        if (!fleetLink) {

            fleetLink = document.createElement("a");
            fleetLink.href = "fleet.html";
            fleetLink.setAttribute("data-page", "fleet");
            fleetLink.id = "fleet-navigation-link";

        }

        fleetLink.innerHTML = `
            <span class="nav-icon" aria-hidden="true">◈</span>
            <span class="nav-label">Fleet &amp; Routes</span>
        `;

        const managementHeading = findManagementHeading(navigation);

        if (managementHeading) {

            ensurePosition(fleetLink, managementHeading, "afterend");

        } else if (!fleetLink.parentElement) {

            navigation.appendChild(fleetLink);

        }

        fleetLink.style.display = hasAuthenticatedUser ? "" : "none";

    }

    // ROUTE MANAGEMENT NAVIGATION
    // FIXED POSITION: IMMEDIATELY AFTER FLEET & ROUTES

    function configureRouteNavigation() {

        const navigation = getSidebarNavigation();

        if (!navigation) {

            console.warn(
                "Sidebar navigation was not found."
            );

            return;

        }

        const session = getSession();

        const hasAuthenticatedUser = Boolean(session.user);

        let routeLink = navigation.querySelector(
            '[data-page="routes"], a[href="routes.html"]'
        );

        if (!routeLink) {

            routeLink = document.createElement("a");
            routeLink.href = "routes.html";
            routeLink.setAttribute("data-page", "routes");
            routeLink.id = "routes-navigation-link";

        }

        routeLink.innerHTML = `
            <span class="nav-icon" aria-hidden="true">⇄</span>
            <span class="nav-label">Route Management</span>
        `;

        const fleetLink = navigation.querySelector(
            '[data-page="fleet"], a[href="fleet.html"]'
        );
        const managementHeading = findManagementHeading(navigation);

        if (fleetLink) {

            ensurePosition(routeLink, fleetLink, "afterend");

        } else if (managementHeading) {

            ensurePosition(routeLink, managementHeading, "afterend");

        } else if (!routeLink.parentElement) {

            navigation.appendChild(routeLink);

        }

        // Route directory is available to all authenticated roles.
        routeLink.style.display = hasAuthenticatedUser ? "" : "none";

    }

    // CONDUCTOR PERFORMANCE NAVIGATION
    // FIXED POSITION: IMMEDIATELY AFTER ROUTE MANAGEMENT

    function configureConductorPerformanceNavigation() {

        const navigation = getSidebarNavigation();

        if (!navigation) {

            return;

        }

        const session = getSession();

        const hasAuthenticatedUser = Boolean(session.user);

        let conductorLink = navigation.querySelector(
            '[data-page="conductors"], a[href="conductors.html"]'
        );

        if (!conductorLink) {

            conductorLink = document.createElement("a");
            conductorLink.href = "conductors.html";
            conductorLink.setAttribute("data-page", "conductors");
            conductorLink.id = "conductors-navigation-link";

        }

        conductorLink.innerHTML = `
            <span class="nav-icon" aria-hidden="true">★</span>
            <span class="nav-label">Conductor Performance</span>
        `;

        const routeLink = navigation.querySelector(
            '[data-page="routes"], a[href="routes.html"]'
        );
        const usersLink = navigation.querySelector(
            '[href="users.html"], [data-page="users"]'
        );

        if (routeLink) {

            ensurePosition(conductorLink, routeLink, "afterend");

        } else if (usersLink) {

            ensurePosition(conductorLink, usersLink, "beforebegin");

        } else if (!conductorLink.parentElement) {

            navigation.appendChild(conductorLink);

        }

        conductorLink.style.display = hasAuthenticatedUser ? "" : "none";

    }

    // NOTIFICATION NAVIGATION

    function configureNotificationNavigation() {

        const navigation = getSidebarNavigation();

        if (!navigation) {

            console.warn(
                "Sidebar navigation was not found. Notification link was not added."
            );

            return;

        }

        // Check whether Notifications already exists.
        let notificationLink = navigation.querySelector(
            '[data-page="notifications"], a[href="notifications.html"]'
        );

        // Create Notifications if it does not exist.
        if (!notificationLink) {

            notificationLink = document.createElement("a");

            notificationLink.href = "notifications.html";

            notificationLink.setAttribute(
                "data-page",
                "notifications"
            );

            notificationLink.className = "notification-nav-link";

            notificationLink.innerHTML = `
                <span class="nav-icon" aria-hidden="true">🔔</span>
                <span class="nav-label">Notifications</span>
                <span
                    id="notification-nav-badge"
                    class="notification-nav-badge"
                    aria-label="Unread notifications"
                    style="display: none;"
                ></span>
            `;

        } else {

            notificationLink.classList.add(
                "notification-nav-link"
            );

        }

        // Ensure the notification badge exists.
        let badge = notificationLink.querySelector(
            "#notification-nav-badge"
        );

        if (!badge) {

            badge = document.createElement("span");

            badge.id = "notification-nav-badge";

            badge.className = "notification-nav-badge";

            badge.setAttribute(
                "aria-label",
                "Unread notifications"
            );

            badge.style.display = "none";

            notificationLink.appendChild(badge);

        }

        // Keep Notifications immediately after Transactions.
        const transactionsLink = navigation.querySelector(
            '[href="transactions.html"], [data-page="transactions"]'
        );

        if (transactionsLink) {

            ensurePosition(notificationLink, transactionsLink, "afterend");

        } else if (!notificationLink.parentElement) {

            navigation.appendChild(notificationLink);

        }

    }

    // NOTIFICATION BADGE

    function updateNotificationBadge(count) {

        const badge = document.getElementById(
            "notification-nav-badge"
        );

        if (!badge) {

            return;

        }

        const unreadCount = Math.max(
            0,
            Number(count) || 0
        );

        if (unreadCount === 0) {

            badge.textContent = "";

            badge.style.display = "none";

            badge.setAttribute(
                "aria-label",
                "No unread notifications"
            );

            return;

        }

        badge.textContent = unreadCount > 99
            ? "99+"
            : String(unreadCount);

        badge.style.display = "inline-flex";

        badge.setAttribute(
            "aria-label",
            `${unreadCount} unread notifications`
        );

    }

    // NOTIFICATION POLLING

    let notificationPollingInterval = null;

    let notificationRequestInProgress = false;

    function getAuthTokenSafely() {

        if (!API) {

            return null;

        }

        return API.getAuthToken();

    }

    async function refreshNotificationBadge() {

        if (!API || !getAuthTokenSafely()) {

            updateNotificationBadge(0);

            return;

        }

        if (
            typeof API.getUnreadNotificationCount !== "function"
        ) {

            console.warn(
                "Notification count API function is unavailable."
            );

            return;

        }

        if (notificationRequestInProgress) {

            return;

        }

        notificationRequestInProgress = true;

        try {

            const unreadCount =
                await API.getUnreadNotificationCount();

            updateNotificationBadge(unreadCount);

        } catch (error) {

            console.error(
                "Unable to refresh notification count:",
                error.message
            );

        } finally {

            notificationRequestInProgress = false;

        }

    }

    function startNotificationPolling() {

        if (notificationPollingInterval) {

            clearInterval(notificationPollingInterval);

        }

        // Get the initial unread count.
        refreshNotificationBadge();

        // Refresh every 30 seconds.
        notificationPollingInterval = setInterval(
            refreshNotificationBadge,
            30000
        );

    }

    // GENERAL NAVIGATION CONFIGURATION

    function configureNavigation() {

        const session = getSession();

        if (!session.user) {

            return;

        }

        const isAdmin =
            session.user.role === "admin";

        // User Management: Admin only.
        const usersLinks = document.querySelectorAll(
            '[href="users.html"], [data-page="users"]'
        );

        usersLinks.forEach(function (link) {

            link.style.display = isAdmin ? "" : "none";

        });

        // Route, Fleet, Conductor Performance & Finance Management: available to all authenticated roles.
        const authenticatedLinks = document.querySelectorAll(
            '[href="routes.html"], [data-page="routes"], ' +
            '[href="fleet.html"], [data-page="fleet"], ' +
            '[href="conductors.html"], [data-page="conductors"], ' +
            '[href="finance.html"], [data-page="finance"]'
        );

        authenticatedLinks.forEach(function (link) {

            link.style.display = "";

        });

        // Highlight the current page.
        const currentPage = getCurrentPage();

        document.querySelectorAll(
            "nav a, .sidebar a, .app-sidebar a"
        ).forEach(function (link) {

            const href = link.getAttribute("href");

            if (!href) {

                return;

            }

            const linkPage = href

                .split("/")

                .pop()

                .split("?")[0]

                .toLowerCase();

            if (linkPage === currentPage) {

                link.classList.add("active");

                link.setAttribute(
                    "aria-current",
                    "page"
                );

            } else {

                link.classList.remove("active");

                link.removeAttribute(
                    "aria-current"
                );

            }

        });

    }

    // LOGOUT CONFIGURATION

    function configureLogout() {

        const logoutButtons = document.querySelectorAll(
            "#logout-button, .logout-button, [data-action='logout']"
        );

        logoutButtons.forEach(function (button) {

            button.addEventListener(
                "click",
                function (event) {

                    event.preventDefault();

                    if (
                        AUTH &&
                        typeof AUTH.logoutUser === "function"
                    ) {

                        AUTH.logoutUser();

                        return;

                    }

                    if (API) {

                        API.removeAuthToken();

                        API.removeCurrentUser();

                    }

                    redirectToLogin();

                }
            );

        });

    }

    // APPLICATION INITIALIZATION

    function initializeApplicationShell() {

        if (!API) {

            console.error(
                "SmartMatatuAPI was not found. Load js/api.js before js/app-shell.js."
            );

            return;

        }

        // First protect the current page.
        const isProtectedPage = protectPage();

        if (!isProtectedPage) {

            return;

        }

        // Display the logged-in user and start AM/PM clock.
        displayCurrentUser();
        startGreetingClock();
        hydrateUserFromBackend();

        // Configure Notifications.
        configureNotificationNavigation();

        // Configure Finance & Reports right after Revenue Reports.
        configureFinanceNavigation();

        // Configure Fleet & Routes right under MANAGEMENT.
        configureFleetNavigation();

        // Configure Route Management right after Fleet & Routes.
        configureRouteNavigation();

        // Configure Conductor Performance right after Route Management.
        configureConductorPerformanceNavigation();

        // Configure general navigation and active links.
        configureNavigation();

        // Configure logout.
        configureLogout();

        // Start notification polling.
        startNotificationPolling();

        console.log(
            "Smart Matatu application shell initialized:",
            getCurrentPage()
        );

    }

    // INITIALIZATION EVENT

    document.addEventListener(
        "DOMContentLoaded",
        initializeApplicationShell
    );

    // PUBLIC APPLICATION SHELL METHODS

    window.SmartMatatuAppShell = {

        initialize: initializeApplicationShell,

        getCurrentPage: getCurrentPage,

        protectPage: protectPage,

        displayCurrentUser: displayCurrentUser,

        applyGreeting: applyGreeting,

        updateAvatar: updateAvatar,

        configureNavigation: configureNavigation,

        configureLogout: configureLogout,

        configureFinanceNavigation:
            configureFinanceNavigation,

        configureFleetNavigation:
            configureFleetNavigation,

        configureRouteNavigation:
            configureRouteNavigation,

        configureConductorPerformanceNavigation:
            configureConductorPerformanceNavigation,

        configureNotificationNavigation:
            configureNotificationNavigation,

        refreshNotificationBadge:
            refreshNotificationBadge,

        updateNotificationBadge:
            updateNotificationBadge

    };

})();
