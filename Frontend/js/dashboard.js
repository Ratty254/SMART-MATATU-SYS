"use strict";

(function () {
    const API = window.SmartMatatuAPI;

    if (!API) {
        console.error("SmartMatatuAPI is not available.");
        return;
    }

    let revenueChart = null;
    let paymentChart = null;
    let routeChart = null;

    let allTransactions = [];

    const elements = {
        totalRevenue: document.getElementById("total-revenue"),
        totalExpenses: document.getElementById("total-expenses"),
        netProfit: document.getElementById("net-profit"),
        profitMarginLabel: document.getElementById("profit-margin-label"),
        activeFleetCount: document.getElementById("active-fleet-count"),
        fleetStatusSummary: document.getElementById("fleet-status-summary"),
        totalTransactions: document.getElementById("total-transactions"),
        totalPassengers: document.getElementById("total-passengers"),
        averageFare: document.getElementById("average-fare"),

        mpesaRevenue: document.getElementById("mpesa-revenue"),
        cashRevenue: document.getElementById("cash-revenue"),
        ussdRevenue: document.getElementById("ussd-revenue"),
        otherRevenue: document.getElementById("other-revenue"),

        fleetPnlBody: document.getElementById("dashboard-fleet-pnl-body"),
        recentTransactionsBody: document.getElementById("recent-transactions-body"),
        lastUpdated: document.getElementById("dashboard-last-updated"),
        downloadReportBtn: document.getElementById("dashboard-download-report"),

        revenueCanvas: document.getElementById("revenue-trend-chart"),
        paymentCanvas: document.getElementById("payment-method-chart"),
        routeCanvas: document.getElementById("route-transactions-chart")
    };

    function getAuthToken() {
        return (
            localStorage.getItem("token") ||
            localStorage.getItem("authToken") ||
            sessionStorage.getItem("token") ||
            ""
        );
    }

    async function fetchJsonWithAuth(url) {
        const token = getAuthToken();
        const response = await fetch(url, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
        });
        if (!response.ok) {
            return null;
        }
        return response.json();
    }

    function getValue(transaction, possibleKeys, fallback = null) {
        for (const key of possibleKeys) {
            if (
                transaction[key] !== undefined &&
                transaction[key] !== null &&
                transaction[key] !== ""
            ) {
                return transaction[key];
            }
        }
        return fallback;
    }

    function getAmount(transaction) {
        return Number(
            getValue(transaction, ["total", "amount", "total_amount"], 0)
        ) || 0;
    }

    function getFare(transaction) {
        return Number(
            getValue(transaction, ["fare", "fare_amount"], 0)
        ) || 0;
    }

    function getPassengers(transaction) {
        return Number(
            getValue(transaction, ["passengers", "passenger_count"], 0)
        ) || 0;
    }

    function getPaymentMethod(transaction) {
        const method = String(
            getValue(
                transaction,
                ["paymentmethod", "payment_method", "paymentMethod"],
                "Other"
            )
        );
        return method.trim().toLowerCase();
    }

    function getDate(transaction) {
        const rawDate = getValue(
            transaction,
            ["dateTime", "date_time", "created_at", "transaction_date", "date"],
            null
        );
        if (!rawDate) {
            return null;
        }
        const date = new Date(rawDate);
        return Number.isNaN(date.getTime()) ? null : date;
    }

    function getTransactionId(transaction) {
        return getValue(
            transaction,
            ["id", "transaction_id", "transactionId"],
            "N/A"
        );
    }

    function getRouteName(transaction) {
        return String(
            getValue(
                transaction,
                ["route_name", "routeName", "route_code", "route", "route_id"],
                "Unassigned"
            )
        );
    }

    function getStatus(transaction) {
        return String(
            getValue(transaction, ["status", "payment_status"], "Unknown")
        );
    }

    function countsTowardRevenue(transaction) {
        const status = getStatus(transaction).toLowerCase();
        return (status === "paid" || status === "underpaid") && getAmount(transaction) > 0;
    }

    function formatCurrency(amount) {
        return API.formatMoney(Number(amount) || 0);
    }

    function formatDate(date) {
        if (!date) {
            return "N/A";
        }
        return API.formatDateTime(date);
    }

    function showDashboardError(message) {
        console.error(message);
        if (typeof API.showMessage === "function") {
            const existingMessage = document.getElementById("dashboard-message");
            if (existingMessage) {
                API.showMessage(existingMessage, message, "error");
            }
        }
    }

    function calculateDashboardStatistics(transactions) {
        const validTransactions = transactions.filter(countsTowardRevenue);

        const totalRevenue = validTransactions.reduce(
            (sum, transaction) => sum + getAmount(transaction),
            0
        );

        const totalPassengers = validTransactions.reduce(
            (sum, transaction) => sum + getPassengers(transaction),
            0
        );

        const totalTransactions = validTransactions.length;

        const averageFare = totalPassengers > 0
            ? totalRevenue / totalPassengers
            : 0;

        return {
            totalRevenue,
            totalTransactions,
            totalPassengers,
            averageFare
        };
    }

    function updateDashboardStatistics(transactions) {
        const statistics = calculateDashboardStatistics(transactions);

        if (elements.totalRevenue) {
            elements.totalRevenue.textContent = formatCurrency(statistics.totalRevenue);
        }

        if (elements.totalTransactions) {
            elements.totalTransactions.textContent =
                statistics.totalTransactions.toLocaleString();
        }

        if (elements.totalPassengers) {
            elements.totalPassengers.textContent =
                statistics.totalPassengers.toLocaleString();
        }

        if (elements.averageFare) {
            elements.averageFare.textContent = formatCurrency(statistics.averageFare);
        }

        updatePaymentMethodStatistics(transactions);
    }

    function updateFinancialAndFleetSummary(financialSummary, fleetData) {
        const kpis = financialSummary?.kpis || {};
        const expenses = Number(kpis.total_expenses || 0);
        const net = Number(kpis.net_profit || 0);
        const margin = Number(kpis.profit_margin_pct || 0);

        if (elements.totalExpenses) {
            elements.totalExpenses.textContent = formatCurrency(expenses);
        }

        if (elements.netProfit) {
            elements.netProfit.textContent = formatCurrency(net);
        }

        if (elements.profitMarginLabel) {
            elements.profitMarginLabel.textContent = `Profit margin: ${margin.toFixed(1)}%`;
        }

        const vehicles = Array.isArray(fleetData?.vehicles) ? fleetData.vehicles : [];
        const activeCount = vehicles.filter(v => v.status === "active").length;
        const assignedCount = vehicles.filter(v => Boolean(v.assigned_route_id)).length;

        if (elements.activeFleetCount) {
            elements.activeFleetCount.textContent = `${activeCount} / ${vehicles.length}`;
        }

        if (elements.fleetStatusSummary) {
            elements.fleetStatusSummary.textContent = `${assignedCount} linked to routes`;
        }

        if (elements.fleetPnlBody) {
            const rows = Array.isArray(financialSummary?.by_vehicle) ? financialSummary.by_vehicle : [];
            if (!rows.length) {
                elements.fleetPnlBody.innerHTML = `
                    <tr>
                        <td colspan="5" class="empty-state">
                            No fleet vehicles registered yet. Visit Fleet &amp; Routes to add vehicles.
                        </td>
                    </tr>
                `;
            } else {
                elements.fleetPnlBody.innerHTML = rows
                    .map(row => {
                        const pnl = Number(row.net_profit || 0);
                        const signClass = pnl >= 0 ? "status-paid" : "status-underpaid";
                        return `
                            <tr>
                                <td><strong>${row.plate_number}</strong></td>
                                <td>${row.assigned_route_name || "Unassigned"}</td>
                                <td>${formatCurrency(row.revenue)}</td>
                                <td>${formatCurrency(row.expenses)}</td>
                                <td class="${signClass}"><strong>${formatCurrency(pnl)}</strong></td>
                            </tr>
                        `;
                    })
                    .join("");
            }
        }
    }

    function updatePaymentMethodStatistics(transactions) {
        const revenue = {
            mpesa: 0,
            cash: 0,
            ussd: 0,
            other: 0
        };

        transactions.filter(countsTowardRevenue).forEach(transaction => {
            const amount = getAmount(transaction);
            const method = getPaymentMethod(transaction);

            if (method.includes("mpesa") || method.includes("m-pesa")) {
                revenue.mpesa += amount;
            } else if (method.includes("cash")) {
                revenue.cash += amount;
            } else if (method.includes("ussd")) {
                revenue.ussd += amount;
            } else {
                revenue.other += amount;
            }
        });

        if (elements.mpesaRevenue) {
            elements.mpesaRevenue.textContent = formatCurrency(revenue.mpesa);
        }

        if (elements.cashRevenue) {
            elements.cashRevenue.textContent = formatCurrency(revenue.cash);
        }

        if (elements.ussdRevenue) {
            elements.ussdRevenue.textContent = formatCurrency(revenue.ussd);
        }

        if (elements.otherRevenue) {
            elements.otherRevenue.textContent = formatCurrency(revenue.other);
        }
    }

    function renderRecentTransactions(transactions) {
        const tbody = elements.recentTransactionsBody;
        if (!tbody) {
            return;
        }

        tbody.innerHTML = "";

        const recentTransactions = [...transactions]
            .sort((a, b) => {
                const dateA = getDate(a);
                const dateB = getDate(b);
                return (dateB?.getTime() || 0) - (dateA?.getTime() || 0);
            })
            .slice(0, 8);

        if (recentTransactions.length === 0) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="7" class="empty-state">
                        No transactions have been recorded yet.
                    </td>
                </tr>
            `;
            return;
        }

        recentTransactions.forEach(transaction => {
            const row = document.createElement("tr");

            const values = [
                getTransactionId(transaction),
                formatCurrency(getFare(transaction)),
                getPassengers(transaction),
                formatCurrency(getAmount(transaction)),
                getPaymentMethod(transaction),
                getStatus(transaction),
                formatDate(getDate(transaction))
            ];

            values.forEach((value, index) => {
                const cell = document.createElement("td");
                cell.textContent = value;

                if (index === 5) {
                    const status = String(value).toLowerCase();
                    cell.classList.add("status-" + status);
                }

                row.appendChild(cell);
            });

            tbody.appendChild(row);
        });
    }

    function groupRevenueByDate(transactions) {
        const grouped = {};

        transactions.filter(countsTowardRevenue).forEach(transaction => {
            const date = getDate(transaction);
            if (!date) {
                return;
            }

            const label = date.toLocaleDateString("en-KE", {
                day: "2-digit",
                month: "short",
                year: "numeric"
            });

            grouped[label] = (grouped[label] || 0) + getAmount(transaction);
        });

        return {
            labels: Object.keys(grouped),
            values: Object.values(grouped)
        };
    }

    function renderRevenueChart(transactions) {
        if (!elements.revenueCanvas || typeof Chart === "undefined") {
            console.warn("Revenue chart canvas or Chart.js is unavailable.");
            return;
        }

        const data = groupRevenueByDate(transactions);

        if (revenueChart) {
            revenueChart.destroy();
        }

        revenueChart = new Chart(elements.revenueCanvas, {
            type: "line",
            data: {
                labels: data.labels,
                datasets: [{
                    label: "Revenue (KSh)",
                    data: data.values,
                    borderWidth: 3,
                    tension: 0.35,
                    fill: false
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        display: true
                    }
                },
                scales: {
                    y: {
                        beginAtZero: true
                    }
                }
            }
        });
    }

    function renderPaymentChart(transactions) {
        if (!elements.paymentCanvas || typeof Chart === "undefined") {
            console.warn("Payment chart canvas or Chart.js is unavailable.");
            return;
        }

        const paymentTotals = {
            "M-Pesa": 0,
            "Cash": 0,
            "USSD": 0,
            "QR": 0,
            "Card": 0,
            "Other": 0
        };

        transactions.filter(countsTowardRevenue).forEach(transaction => {
            const method = getPaymentMethod(transaction);
            const amount = getAmount(transaction);

            if (method.includes("mpesa") || method.includes("m-pesa")) {
                paymentTotals["M-Pesa"] += amount;
            } else if (method.includes("cash")) {
                paymentTotals["Cash"] += amount;
            } else if (method.includes("ussd")) {
                paymentTotals["USSD"] += amount;
            } else if (method.includes("qr")) {
                paymentTotals["QR"] += amount;
            } else if (method.includes("card")) {
                paymentTotals["Card"] += amount;
            } else {
                paymentTotals["Other"] += amount;
            }
        });

        if (paymentChart) {
            paymentChart.destroy();
        }

        paymentChart = new Chart(elements.paymentCanvas, {
            type: "doughnut",
            data: {
                labels: Object.keys(paymentTotals),
                datasets: [{
                    label: "Revenue",
                    data: Object.values(paymentTotals)
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        position: "bottom"
                    }
                }
            }
        });
    }

    function renderRouteChart(transactions) {
        if (!elements.routeCanvas || typeof Chart === "undefined") {
            console.warn("Route chart canvas or Chart.js is unavailable.");
            return;
        }

        const routeTotals = {};

        transactions.filter(countsTowardRevenue).forEach(transaction => {
            const route = getRouteName(transaction);
            routeTotals[route] = (routeTotals[route] || 0) + 1;
        });

        if (routeChart) {
            routeChart.destroy();
        }

        routeChart = new Chart(elements.routeCanvas, {
            type: "bar",
            data: {
                labels: Object.keys(routeTotals),
                datasets: [{
                    label: "Transactions",
                    data: Object.values(routeTotals),
                    borderWidth: 1
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        display: false
                    }
                },
                scales: {
                    y: {
                        beginAtZero: true,
                        ticks: {
                            precision: 0
                        }
                    }
                }
            }
        });
    }

    async function handleDownloadReport() {
        try {
            const token = getAuthToken();
            const response = await fetch("/api/reports/financial/download", {
                headers: token ? { Authorization: `Bearer ${token}` } : {}
            });
            if (!response.ok) {
                throw new Error("Unable to download financial report.");
            }
            const blob = await response.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `smart-matatu-report-${new Date().toISOString().slice(0, 10)}.csv`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
        } catch (error) {
            showDashboardError(error.message || "Report download failed.");
        }
    }

    async function loadDashboard() {
        try {
            if (elements.recentTransactionsBody) {
                elements.recentTransactionsBody.innerHTML = `
                    <tr>
                        <td colspan="7" class="empty-state">
                            Loading transactions...
                        </td>
                    </tr>
                `;
            }

            const [transactions, financialSummary, fleetData] = await Promise.all([
                API.getTransactions(),
                fetchJsonWithAuth("/api/analytics/financial-summary"),
                fetchJsonWithAuth("/api/vehicles")
            ]);

            allTransactions = Array.isArray(transactions)
                ? transactions
                : [];

            updateDashboardStatistics(allTransactions);
            updateFinancialAndFleetSummary(financialSummary, fleetData);
            renderRecentTransactions(allTransactions);

            renderRevenueChart(allTransactions);
            renderPaymentChart(allTransactions);
            renderRouteChart(allTransactions);

            if (elements.lastUpdated) {
                elements.lastUpdated.textContent =
                    "Last updated: " + new Date().toLocaleString("en-KE");
            }
        } catch (error) {
            console.error("Dashboard loading failed:", error);

            showDashboardError(
                error.message || "Unable to load dashboard information."
            );

            if (elements.recentTransactionsBody) {
                elements.recentTransactionsBody.innerHTML = `
                    <tr>
                        <td colspan="7" class="empty-state">
                            Unable to load transactions. Please refresh the page.
                        </td>
                    </tr>
                `;
            }
        }
    }

    function initializeDashboard() {
        const refreshButton = document.getElementById("refresh-dashboard");

        if (refreshButton) {
            refreshButton.addEventListener("click", loadDashboard);
        }

        if (elements.downloadReportBtn) {
            elements.downloadReportBtn.addEventListener("click", handleDownloadReport);
        }

        loadDashboard();
    }

    document.addEventListener("DOMContentLoaded", initializeDashboard);

    window.SmartMatatuDashboard = {
        loadDashboard,
        getTransactions: () => [...allTransactions]
    };
})();