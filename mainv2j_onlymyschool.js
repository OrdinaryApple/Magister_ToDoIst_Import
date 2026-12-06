
// ==UserScript==
// @name         Magister -> Todoist
// @version      1.4
// @description  Automatically synchronizes Magister homework with Todoist
// @match        *.magister.net/*
// @run-at       document-start
// @sandbox      raw
// @grant        none
// ==/UserScript==

(() => {
    "use strict";
    // Only run this integration on Frencken Magister
if (window.location.hostname !== "frencken.magister.net") {
    console.warn("Magister sync: Not running outside Frencken.");
    return;
}

    // ==========================================
    // CONFIGURATION
    // ==========================================

    const TODOIST_TOKEN = "c163112c914bc85c8a8ae532b23e91b5dfb70897";

    const TODOIST_API = "https://api.todoist.com/api/v1";
    // ==========================================
// TWO-WAY SYNCHRONIZATION SETTINGS
// ==========================================

const TWO_WAY_SYNC_DRY_RUN = true;

const TODOIST_SYNC_INTERVAL_MS = 60 * 1000;

const MAGISTER_TODOIST_STORAGE_KEY =
    "magisterTodoistTaskLinks_v1";
    const UPCOMING_DAYS = 60;

    const TODOIST_PROJECT_NAME = "School";
    const TODOIST_LABEL_NAME = "huiswerk";

    // Magister subject -> Todoist section

    const SUBJECT_SECTIONS = {
        "Engels": "Engels",
        "Wiskunde B": "Wiskunde B",
        "Bedrijfseconomie": "Bedrijfseconomie",
        "Natuurkunde": "Natuurkunde",
        "Wiskunde D": "Wiskunde D",
        "Duits": "Duits",
        "Nederlands": "Nederlands",
        "Scheikunde": "Scheikunde",
        "Maatschappijleer": "Maatschappijleer",
        "CKV": "CKV"
    };

    const DEFAULT_SECTION = "Overig";


    // ==========================================
    // GENERAL HELPERS
    // ==========================================

    function normalizeName(name) {
        return String(name || "")
            .trim()
            .toLocaleLowerCase("nl-NL");
    }


    function getSectionNameForSubject(subject) {
        const subjects = String(subject || "")
            .split(",")
            .map(name => name.trim())
            .filter(Boolean);

        if (!subjects.length) return DEFAULT_SECTION;

        const sections = subjects.map(name => {
            const match = Object.keys(SUBJECT_SECTIONS).find(
                key => normalizeName(key) === normalizeName(name)
            );

            return match
                ? SUBJECT_SECTIONS[match]
                : DEFAULT_SECTION;
        });

        // If a lesson has multiple subjects assigned to
        // different sections, put it in Overig.

        return sections.every(section => section === sections[0])
            ? sections[0]
            : DEFAULT_SECTION;
    }


    // ==========================================
    // HTML TO TEXT
    // ==========================================

    function htmlToText(html) {
        const doc = new DOMParser().parseFromString(
            String(html || ""),
            "text/html"
        );

        const blockTags = new Set([
            "ADDRESS",
            "ARTICLE",
            "ASIDE",
            "BLOCKQUOTE",
            "DIV",
            "DL",
            "FIELDSET",
            "FIGCAPTION",
            "FIGURE",
            "FOOTER",
            "FORM",
            "H1",
            "H2",
            "H3",
            "H4",
            "H5",
            "H6",
            "HEADER",
            "HR",
            "MAIN",
            "OL",
            "P",
            "PRE",
            "SECTION",
            "TABLE",
            "TR",
            "UL"
        ]);

        function convert(node) {

            // Text node
            if (node.nodeType === 3) {
                return node.nodeValue || "";
            }

            // Ignore non-element nodes
            if (node.nodeType !== 1) {
                return "";
            }

            const tag = node.tagName;

            // Explicit line break
            if (tag === "BR") {
                return "\n";
            }

            // Convert children
            const children = Array.from(node.childNodes)
                .map(convert)
                .join("");

            // Preserve list items
            if (tag === "LI") {
                return `\n• ${children.trim()}\n`;
            }

            // Preserve block element boundaries
            if (blockTags.has(tag)) {
                return `\n${children}\n`;
            }

            // Inline elements remain inline
            return children;
        }

        return convert(doc.body)
            .replace(/\u00a0/g, " ")
            .replace(/\r\n?/g, "\n")
            .split("\n")
            .map(line =>
                line.replace(/[ \t]+/g, " ").trim()
            )
            .join("\n")
            .replace(/\n{3,}/g, "\n\n")
            .trim();
    }


    // ==========================================
    // DATE HANDLING
    // ==========================================

    function isoDatumAmsterdam(date) {
        if (isNaN(date.getTime())) return "";

        const parts = new Intl.DateTimeFormat("en-CA", {
            timeZone: "Europe/Amsterdam",
            year: "numeric",
            month: "2-digit",
            day: "2-digit"
        }).formatToParts(date);

        const p = Object.fromEntries(
            parts.map(x => [x.type, x.value])
        );

        return `${p.year}-${p.month}-${p.day}`;
    }
// ==========================================
// UPCOMING MAGISTER APPOINTMENTS
// ==========================================

function formatMagisterDateTime(date) {
    const pad = (value, length = 2) =>
        String(value).padStart(length, "0");

    return (
        `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
        `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
        `.${pad(date.getMilliseconds(), 3)}`
    );
}


function widenAfsprakenUrl(rawUrl) {

    try {
        const url = new URL(
            String(rawUrl),
            window.location.origin
        );

        if (!url.pathname.includes("/afspraken")) {
            return rawUrl;
        }

        const from = new Date();

        const until = new Date(from);
        until.setDate(until.getDate() + UPCOMING_DAYS);

        // Replace the original date range

        url.searchParams.set(
            "van",
            formatMagisterDateTime(from)
        );

        url.searchParams.set(
            "tot",
            formatMagisterDateTime(until)
        );

        if (!url.searchParams.has("status")) {
            url.searchParams.set("status", "1");
        }

        console.log(
            "Magister: Requesting upcoming appointments until:",
            formatMagisterDateTime(until)
        );

        return url.href;

    } catch (error) {

        console.warn(
            "Magister: Could not extend appointments URL:",
            error
        );

        return rawUrl;
    }
}

    // ==========================================
    // MAGISTER DATA
    // ==========================================
function opslaan(data) {
    let n = 0;
    const homeworkTasks = [];
    const now = Date.now();

    for (const les of data.Items || []) {

        if (
            !les.Vakken?.length ||
            les.InfoType !== 1 ||
            les.Afgerond !== false
        ) continue;

        const date = new Date(les.Start);

        if (
            isNaN(date.getTime()) ||
            date.getTime() <= now
        ) continue;

        n++;

        const vak = les.Vakken
            .map(v => v.Naam)
            .filter(Boolean)
            .join(", ");

        const isoDate = isoDatumAmsterdam(date);
        const dueDateTime = date.toISOString();

        const huiswerk = htmlToText(les.Inhoud);

        window["vak_" + n] = vak;

        window["datum_" + n] = date.toLocaleDateString(
            "nl-NL",
            { timeZone: "Europe/Amsterdam" }
        );

        window["datumISO_" + n] = isoDate;
        window["huiswerk_" + n] = huiswerk;
        window["hw_" + n] = true;

        // Prepare Todoist task

        if (vak && isoDate) {
            homeworkTasks.push({
                magisterId: String(les.Id),
                content: vak,
                description: huiswerk,
                date: dueDateTime,
                section: getSectionNameForSubject(vak)
            });
        }
    }

    // Remove old variables

    for (
        let i = n + 1;
        i <= (window.lesAantal || 0);
        i++
    ) {
        delete window["vak_" + i];
        delete window["datum_" + i];
        delete window["datumISO_" + i];
        delete window["huiswerk_" + i];
        delete window["hw_" + i];
    }

    window.lesAantal = n;

    console.log(
        `Magister: ${n} upcoming lessons saved, ${homeworkTasks.length} with homework.`
    );

    return homeworkTasks;
}   // ==========================================
    // TODOIST API
    // ==========================================

    async function todoistRequest(path, options = {}) {

        const response = await window.fetch(
            TODOIST_API + path,
            {
                ...options,
                headers: {
                    "Authorization": `Bearer ${TODOIST_TOKEN}`,
                    "Content-Type": "application/json",
                    ...(options.headers || {})
                }
            }
        );

        if (!response.ok) {
            const error = await response.text();

            throw new Error(
                `Todoist API ${response.status}: ${error}`
            );
        }

        if (response.status === 204) return null;

        return response.json();
    }


    // Get all pages from a Todoist endpoint

    async function getAllTodoistItems(path, extraParams = {}) {

        const items = [];
        let cursor = null;

        do {
            const params = new URLSearchParams({
                limit: "200"
            });

            for (const [key, value] of Object.entries(extraParams)) {
                if (value !== undefined && value !== null) {
                    params.set(key, value);
                }
            }

            if (cursor) {
                params.set("cursor", cursor);
            }

            const data = await todoistRequest(
                `${path}?${params.toString()}`
            );

            if (!Array.isArray(data.results)) {
                throw new Error(`Unexpected response from ${path}`);
            }

            items.push(...data.results);

            cursor = data.next_cursor || null;

        } while (cursor);

        return items;
    }


    // ==========================================
    // FIND TODOIST DESTINATION
    // ==========================================

    async function getTodoistDestination() {

        console.log("Todoist: Finding destination...");


        // Find project

        const projects = await getAllTodoistItems("/projects");

        const project = projects.find(
            p => normalizeName(p.name) ===
                 normalizeName(TODOIST_PROJECT_NAME)
        );

        if (!project) {
            throw new Error(
                `Project "${TODOIST_PROJECT_NAME}" not found.`
            );
        }
todoistProjectIdForSync = project.id;

        // Get all sections inside the project

        const sections = await getAllTodoistItems("/sections", {
            project_id: project.id
        });

        // Store sections for quick lookup

        const sectionMap = new Map(
            sections.map(section => [
                normalizeName(section.name),
                section
            ])
        );


        // Find label

        const labels = await getAllTodoistItems("/labels");

        let label = labels.find(
            l => normalizeName(l.name) ===
                 normalizeName(TODOIST_LABEL_NAME)
        );


        // Create label if it doesn't exist

        if (!label) {
            console.log("Todoist: Creating label...");

            label = await todoistRequest("/labels", {
                method: "POST",
                body: JSON.stringify({
                    name: TODOIST_LABEL_NAME
                })
            });
        }


        console.log("Todoist: Destination found.");

        return {
            project_id: project.id,
            sections: sectionMap,
            label_name: label.name
        };
    }


    // ==========================================
    // DUPLICATE DETECTION
    // ==========================================

    function taskKey(content, date) {
    const name = normalizeName(content);
    const day = String(date || "").slice(0, 10);

    if (!name || !day) return "";

    return `${name}|${day}`;
}
    // ==========================================
// TWO-WAY SYNCHRONIZATION DATA
// ==========================================

let magisterTodoistLinks = {};

try {
    magisterTodoistLinks = JSON.parse(
        localStorage.getItem(MAGISTER_TODOIST_STORAGE_KEY) || "{}"
    );
} catch (error) {
    console.warn("Could not load synchronization mappings.", error);
}

const magisterAppointments = new Map();

let magisterPersonId = null;
let magisterBearerToken = null;
let todoistProjectIdForSync = null;

const todoistOriginatedMagisterUpdates = new Set();
const recentMagisterChanges = new Map();

let todoistSyncRunning = false;


// Save the connection between Magister and Todoist

function saveMagisterTodoistLink(magisterId, todoistId) {

    if (!magisterId || !todoistId) return;

    magisterTodoistLinks[String(magisterId)] = String(todoistId);

    localStorage.setItem(
        MAGISTER_TODOIST_STORAGE_KEY,
        JSON.stringify(magisterTodoistLinks)
    );
}


// Retrieve the Todoist ID belonging to a Magister appointment

function getTodoistIdForMagister(magisterId) {

    return magisterTodoistLinks[String(magisterId)] || null;
}


// Cache Magister appointments received from the API

function cacheMagisterAppointments(data, sourceUrl) {

    const personMatch = String(sourceUrl || "").match(
        /\/api\/personen\/([^/]+)\/afspraken(?:\?|$)/
    );

    if (personMatch) {
        magisterPersonId = personMatch[1];
    }

    for (const appointment of data.Items || []) {

        if (
            appointment.Id == null ||
            appointment.InfoType !== 1 ||
            !appointment.Vakken?.length
        ) continue;

        magisterAppointments.set(
            String(appointment.Id),
            appointment
        );
    }
}


// Check whether an existing Todoist task is the same homework

function todoistTaskMatchesHomework(task, item) {

    // Subject must match
    if (
        normalizeName(task.content) !== normalizeName(item.content)
    ) {
        return false;
    }

    if (!task.due) return false;

    // Compare exact lesson start time, allowing 1 minute tolerance
    if (task.due.datetime) {

        const taskTime = new Date(task.due.datetime).getTime();
        const magisterTime = new Date(item.date).getTime();

        return (
            Number.isFinite(taskTime) &&
            Number.isFinite(magisterTime) &&
            Math.abs(taskTime - magisterTime) < 60000
        );
    }

    // Handle date-only deadlines
    if (task.due.date) {

        const magisterDate = isoDatumAmsterdam(
            new Date(item.date)
        );

        return task.due.date === magisterDate;
    }

    return false;
}

    // ==========================================
    // TODOIST SYNCHRONIZATION
    // ==========================================

 async function syncTodoist(items) {

    console.log("Todoist: Starting synchronization...");

    if (!items.length) return;

    const destination = await getTodoistDestination();

    console.log("Todoist: Retrieving existing tasks...");

    const existingTasks = await getAllTodoistItems("/tasks");

    // Also check recently completed tasks
    let completedTasks = [];

    try {
        completedTasks = await getCompletedTodoistTasks(
            destination.project_id
        );
    } catch (error) {
        console.warn(
            "Todoist: Could not retrieve completed tasks:",
            error
        );
    }

    const existing = [
        ...existingTasks,
        ...completedTasks
    ];

    let created = 0;
    let skipped = 0;

    for (const item of items) {

        // Check whether this Magister assignment is already linked

const mappedTodoistId = getTodoistIdForMagister(
    item.magisterId
);

if (
    mappedTodoistId &&
    existing.some(task =>
        String(task.id) === String(mappedTodoistId)
    )
) {

    skipped++;

    console.log(
        "Todoist: Already linked:",
        item.content,
        item.magisterId
    );

    continue;
}

// Find an existing matching task

const matches = existing.filter(task =>
    todoistTaskMatchesHomework(task, item)
);

        if (matches.length > 0) {

            // Only establish a mapping when the match is unambiguous

            if (
                matches.length === 1 &&
                item.magisterId
            ) {
                saveMagisterTodoistLink(
                    item.magisterId,
                    matches[0].id
                );
            }

            skipped++;

            console.log(
                "Todoist: Already exists:",
                item.content,
                item.date
            );

            continue;
        }

        // Find the correct section

        const section = destination.sections.get(
            normalizeName(item.section)
        );

        if (!section) {

            skipped++;

            console.error(
                `Todoist: Section "${item.section}" not found.`
            );

            continue;
        }

        // Create the task

        const payload = {
            content: item.content,
            description: item.description,

            due_datetime: item.date,

            project_id: destination.project_id,
            section_id: section.id,

            labels: [destination.label_name]
        };

        const createdTask = await todoistRequest("/tasks", {
            method: "POST",
            body: JSON.stringify(payload)
        });

        // Store the permanent connection

        if (createdTask?.id && item.magisterId) {

            saveMagisterTodoistLink(
                item.magisterId,
                createdTask.id
            );

        }

        existing.push(createdTask);

        created++;

        console.log(
            "Todoist: Created:",
            item.content,
            "| Magister ID:",
            item.magisterId,
            "| Todoist ID:",
            createdTask.id
        );
    }

    console.log(
        `Todoist: Finished. ${created} created, ${skipped} skipped.`
    );
}
// ==========================================
// COMPLETED TODOIST TASKS
// ==========================================

async function getCompletedTodoistTasks(projectId) {

    const since = new Date(
        Date.now() - 89 * 24 * 60 * 60 * 1000
    ).toISOString();

    const until = new Date(
        Date.now() + 60 * 1000
    ).toISOString();

    const tasks = [];
    let cursor = null;

    do {

        const params = new URLSearchParams({
            since,
            until,
            project_id: String(projectId),
            limit: "200"
        });

        if (cursor) {
            params.set("cursor", cursor);
        }

        const data = await todoistRequest(
            `/tasks/completed/by_completion_date?${params}`
        );

        if (!Array.isArray(data.items)) {
            throw new Error(
                "Unexpected Todoist completed-task response."
            );
        }

        tasks.push(...data.items);

        cursor = data.next_cursor || null;

    } while (cursor);

    return tasks;
}


// ==========================================
// MAGISTER -> TODOIST
// ==========================================

async function syncMagisterCompletionToTodoist(
    magisterId,
    completed
) {

    const todoistId = getTodoistIdForMagister(magisterId);

    if (!todoistId) {

        console.warn(
            "Two-way sync: No Todoist mapping for Magister:",
            magisterId
        );

        return;
    }

    if (TWO_WAY_SYNC_DRY_RUN) {

        console.log(
            `[DRY RUN] Would set Todoist task ${todoistId} to completed=${completed}`
        );

        return;
    }

    const encodedId = encodeURIComponent(todoistId);

    let isActive = false;

    try {

        // GET /tasks/{id} only returns active tasks

        await todoistRequest(`/tasks/${encodedId}`);

        isActive = true;

    } catch (error) {

        if (!String(error.message).includes("API 404")) {
            throw error;
        }

        isActive = false;
    }

    if (completed && isActive) {

        await todoistRequest(
            `/tasks/${encodedId}/close`,
            { method: "POST" }
        );

        console.log(
            "Two-way sync: Todoist task completed:",
            todoistId
        );

    } else if (!completed && !isActive) {

        await todoistRequest(
            `/tasks/${encodedId}/reopen`,
            { method: "POST" }
        );

        console.log(
            "Two-way sync: Todoist task reopened:",
            todoistId
        );
    }

    recentMagisterChanges.set(
        String(magisterId),
        Date.now()
    );
}


// ==========================================
// TODOIST -> MAGISTER
// ==========================================

async function syncMagisterCompletionFromTodoist(
    magisterId,
    completed
) {

    const id = String(magisterId);

    const appointment = magisterAppointments.get(id);

    if (!appointment) {

        console.warn(
            "Two-way sync: Magister appointment not cached:",
            id
        );

        return;
    }

    if (Boolean(appointment.Afgerond) === completed) {
        return;
    }

    // Test mode: do not modify Magister

    if (TWO_WAY_SYNC_DRY_RUN) {

        console.log(
            `[DRY RUN] Would set Magister appointment ${id} to Afgerond=${completed}`
        );

        return;
    }

    if (!magisterPersonId || !magisterBearerToken) {

        console.warn(
            "Two-way sync: Magister authentication is unavailable."
        );

        return;
    }

    // Copy the complete appointment object

    const payload = JSON.parse(
        JSON.stringify(appointment)
    );

    payload.Afgerond = completed;

    delete payload.$promise;
    delete payload.$resolved;

    // Prevent this PUT from triggering a reverse sync

    todoistOriginatedMagisterUpdates.add(id);

    try {

        const url =
            `${window.location.origin}/api/personen/` +
            `${encodeURIComponent(magisterPersonId)}/afspraken/` +
            `${encodeURIComponent(id)}`;

        const response = await window.fetch(url, {

            method: "PUT",

            credentials: "same-origin",

            headers: {
                "Authorization": magisterBearerToken,
                "Accept": "application/json, text/plain, */*",
                "Content-Type": "application/json;charset=utf-8"
            },

            body: JSON.stringify(payload)
        });

        if (!response.ok) {

            throw new Error(
                `Magister API ${response.status}: ${await response.text()}`
            );
        }

        // Update the local cache

        appointment.Afgerond = completed;

        recentMagisterChanges.set(id, Date.now());

        console.log(
            "Two-way sync: Magister updated:",
            id,
            "| Afgerond:",
            completed
        );

    } finally {

        // Safety cleanup in case the request fails

        setTimeout(() => {
            todoistOriginatedMagisterUpdates.delete(id);
        }, 5000);
    }
}


// ==========================================
// PERIODIC TODOIST -> MAGISTER SYNC
// ==========================================

async function syncTodoistToMagister() {

    if (todoistSyncRunning) return;

    if (
        !Object.keys(magisterTodoistLinks).length ||
        !magisterPersonId ||
        !magisterAppointments.size
    ) {
        return;
    }

    todoistSyncRunning = true;

    try {

        const projectId =
            todoistProjectIdForSync ||
            (await getTodoistDestination()).project_id;

        // Retrieve active tasks

        const activeTasks = await getAllTodoistItems(
            "/tasks",
            { project_id: projectId }
        );

        // Retrieve completed tasks

        const completedTasks = await getCompletedTodoistTasks(
            projectId
        );

        const activeIds = new Set(
            activeTasks.map(task => String(task.id))
        );

        const completedIds = new Set(
            completedTasks.map(task => String(task.id))
        );

        // Synchronize every linked homework assignment

        for (const [magisterId, todoistId] of
            Object.entries(magisterTodoistLinks)) {

            // Allow recent manual Magister changes to settle

            const recentChange =
                recentMagisterChanges.get(magisterId) || 0;

            if (Date.now() - recentChange < 15000) {
                continue;
            }

            let desiredStatus = null;

            if (activeIds.has(String(todoistId))) {

                desiredStatus = false;

            } else if (completedIds.has(String(todoistId))) {

                desiredStatus = true;
            }

            // Ignore deleted or unavailable Todoist tasks

            if (desiredStatus === null) {
                continue;
            }

            await syncMagisterCompletionFromTodoist(
                magisterId,
                desiredStatus
            );
        }

    } catch (error) {

        console.error(
            "Todoist -> Magister synchronization failed:",
            error
        );

    } finally {

        todoistSyncRunning = false;
    }
}
    // ==========================================
    // SYNCHRONIZATION QUEUE
    // ==========================================

    let syncQueue = Promise.resolve();

    const pendingSyncs = new Set();
    const completedSyncs = new Set();


    function scheduleTodoistSync(items) {

        if (!items.length) return;

        if (
            !TODOIST_TOKEN ||
            TODOIST_TOKEN === "PASTE_YOUR_NEW_API_TOKEN_HERE"
        ) {
            console.warn("Todoist: API token not configured.");
            return;
        }

        const fingerprint = JSON.stringify(items);


        // Prevent identical requests from running twice

        if (
            pendingSyncs.has(fingerprint) ||
            completedSyncs.has(fingerprint)
        ) {
            return;
        }

        pendingSyncs.add(fingerprint);


        // Run synchronizations sequentially

        syncQueue = syncQueue.then(async () => {

            try {
                await syncTodoist(items);

                completedSyncs.add(fingerprint);

            } catch (error) {
                console.error(
                    "Todoist synchronization failed:",
                    error
                );

            } finally {
                pendingSyncs.delete(fingerprint);
            }
        });
    }


    // ==========================================
    // PROCESS MAGISTER RESPONSE
    // ==========================================

  function verwerkMagister(data, sourceUrl) {

    if (!data || !Array.isArray(data.Items)) return;

    // Save full appointment data for two-way synchronization
    cacheMagisterAppointments(data, sourceUrl);

    const items = opslaan(data);

    scheduleTodoistSync(items);
}


// ==========================================
// MAGISTER REQUEST HELPERS
// ==========================================

function isAfsprakenCollectionUrl(url) {

    return /\/api\/personen\/[^/]+\/afspraken\/?(?:\?.*)?$/
        .test(String(url));
}


function captureMagisterAuthorization(headers) {

    try {

        if (!headers) return;

        const parsedHeaders = new Headers(headers);

        const authorization = parsedHeaders.get("Authorization");

        if (authorization) {
            // Keep the current token in memory only
            magisterBearerToken = authorization;
        }

    } catch (error) {
        // Ignore unavailable headers
    }
}


function handleMagisterPutSuccess(url, rawBody) {

    const match = String(url).match(
        /\/api\/personen\/([^/]+)\/afspraken\/(\d+)/
    );

    if (!match) return;

    const personId = match[1];
    const magisterId = String(match[2]);

    magisterPersonId = personId;

    // Ignore updates initiated by Todoist
    if (todoistOriginatedMagisterUpdates.has(magisterId)) {

        todoistOriginatedMagisterUpdates.delete(magisterId);
        return;
    }

    try {

        const appointment = typeof rawBody === "string"
            ? JSON.parse(rawBody)
            : rawBody;

        if (
            !appointment ||
            typeof appointment.Afgerond !== "boolean"
        ) {
            return;
        }

        // Update local cache

        const cached = magisterAppointments.get(magisterId);

        if (cached) {
            cached.Afgerond = appointment.Afgerond;
        }

        // Synchronize with Todoist

        syncMagisterCompletionToTodoist(
            magisterId,
            appointment.Afgerond
        ).catch(error => {

            console.error(
                "Magister -> Todoist completion sync failed:",
                error
            );
        });

    } catch (error) {

        console.warn(
            "Could not process Magister completion:",
            error
        );
    }
}


// ==========================================
// INTERCEPT MAGISTER FETCH
// ==========================================

const oudeFetch = window.fetch;

window.fetch = function (...args) {

    const request = args[0] instanceof Request
        ? args[0]
        : null;

    let url = String(
        request?.url || args[0] || ""
    );

    const method = String(
        args[1]?.method || request?.method || "GET"
    ).toUpperCase();

    // Capture authentication from normal Magister requests

    captureMagisterAuthorization(request?.headers);
    captureMagisterAuthorization(args[1]?.headers);

    // Keep a copy of the PUT body

    const bodyPromise = method === "PUT"
        ? Promise.resolve(
            args[1]?.body ??
            (request ? request.clone().text() : null)
        )
        : Promise.resolve(null);

    // Extend only the appointments collection request

    if (
        method === "GET" &&
        isAfsprakenCollectionUrl(url)
    ) {

        const extendedUrl = widenAfsprakenUrl(url);

        if (request) {
            args[0] = new Request(extendedUrl, request);
        } else {
            args[0] = extendedUrl;
        }

        url = extendedUrl;
    }

    const resultaat = oudeFetch.apply(this, args);

    // Process appointments

    if (
        method === "GET" &&
        isAfsprakenCollectionUrl(url)
    ) {

        resultaat
            .then(response => {

                if (!response.ok) return;

                return response.clone()
                    .json()
                    .then(data => verwerkMagister(data, url));
            })
            .catch(error => {

                console.warn(
                    "Magister fetch processing error:",
                    error
                );
            });
    }

    // Process completion changes

    if (
        method === "PUT" &&
        /\/api\/personen\/[^/]+\/afspraken\/\d+/.test(url)
    ) {

        resultaat
            .then(response => {

                if (!response.ok) return;

                return bodyPromise.then(body => {

                    handleMagisterPutSuccess(url, body);
                });
            })
            .catch(error => {

                console.warn(
                    "Magister PUT processing error:",
                    error
                );
            });
    }

    return resultaat;
};


// ==========================================
// INTERCEPT MAGISTER XMLHttpRequest
// ==========================================

const oudeOpen = XMLHttpRequest.prototype.open;
const oudeSend = XMLHttpRequest.prototype.send;
const oudeSetRequestHeader =
    XMLHttpRequest.prototype.setRequestHeader;


// Capture Magister authorization header

XMLHttpRequest.prototype.setRequestHeader = function (
    name,
    value
) {

    if (String(name).toLowerCase() === "authorization") {

        magisterBearerToken = String(value);
    }

    return oudeSetRequestHeader.call(
        this,
        name,
        value
    );
};


// Intercept requests

XMLHttpRequest.prototype.open = function (
    method,
    url,
    ...args
) {

    this.magisterMethod = String(method).toUpperCase();

    let targetUrl = new URL(
        String(url),
        window.location.origin
    ).href;

    if (
        this.magisterMethod === "GET" &&
        isAfsprakenCollectionUrl(targetUrl)
    ) {

        targetUrl = widenAfsprakenUrl(targetUrl);
    }

    this.magisterUrl = targetUrl;

    return oudeOpen.call(
        this,
        method,
        targetUrl,
        ...args
    );
};


// Process responses

XMLHttpRequest.prototype.send = function (...args) {

    const method = this.magisterMethod;
    const url = this.magisterUrl;
    const requestBody = args[0];

    // GET appointments

    if (
        method === "GET" &&
        isAfsprakenCollectionUrl(url)
    ) {

        this.addEventListener("load", () => {

            if (this.status < 200 || this.status >= 300) {
                return;
            }

            try {

                const data = this.responseType === "json"
                    ? this.response
                    : JSON.parse(this.responseText);

                verwerkMagister(data, url);

            } catch (error) {

                console.warn(
                    "Magister XHR processing error:",
                    error
                );
            }
        });
    }

    // PUT completion changes

    if (
        method === "PUT" &&
        /\/api\/personen\/[^/]+\/afspraken\/\d+/.test(url)
    ) {

        this.addEventListener("load", () => {

            if (this.status < 200 || this.status >= 300) {
                return;
            }

            handleMagisterPutSuccess(
                url,
                requestBody
            );
        });
    }

    return oudeSend.apply(this, args);
};
// ==========================================
// START TWO-WAY SYNCHRONIZATION
// ==========================================

setTimeout(() => {
    syncTodoistToMagister();
}, 10000);

setInterval(() => {
    syncTodoistToMagister();
}, TODOIST_SYNC_INTERVAL_MS);


console.log("Magister -> Todoist script loaded.");

})();
};
