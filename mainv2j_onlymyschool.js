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

    // ==========================================
    // CONFIGURATION
    // ==========================================
const UPCOMING_DAYS = 60;
    const TODOIST_TOKEN = "PASTE_YOUR_NEW_TODOIST_TOKEN_HERE";

    const TODOIST_API = "https://api.todoist.com/api/v1";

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

        // Ignore invalid or past lessons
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

        // Save original Magister variables

        window["vak_" + n] = vak;

        window["datum_" + n] = date.toLocaleDateString("nl-NL", {
            timeZone: "Europe/Amsterdam"
        });

        window["datumISO_" + n] = isoDate;
        window["huiswerk_" + n] = huiswerk;
        window["hw_" + n] = true;

        // Prepare Todoist task

        if (vak && isoDate) {
            homeworkTasks.push({
                content: vak,
                description: huiswerk,
                date: dueDateTime,
                section: getSectionNameForSubject(vak)
            });
        }
    }

    // Remove old variables

    for (let i = n + 1; i <= (window.lesAantal || 0); i++) {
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
}

    // ==========================================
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

  function taskKey(content, date, description = "") {
    const name = normalizeName(content);
    const day = String(date || "").slice(0, 10);
    const details = normalizeName(description).replace(/\s+/g, " ");

    if (!name || !day) return "";

    return `${name}|${day}|${details}`;
}


    // ==========================================
    // TODOIST SYNCHRONIZATION
    // ==========================================

    async function syncTodoist(items) {

        console.log("Todoist: Starting synchronization...");

        if (!items.length) return;


        // Find project, sections and label

        const destination = await getTodoistDestination();


        // Retrieve all active tasks

        console.log("Todoist: Retrieving existing tasks...");

        const existingTasks = await getAllTodoistItems("/tasks");

        const existing = new Set(
            existingTasks
                .map(task =>
                    taskKey(task.content, task.due?.date, task.description)
                )
                .filter(Boolean)
        );


        // Process homework

        let created = 0;
        let skipped = 0;

        for (const item of items) {

            const key = taskKey(item.content, item.date, item.description);


            // Skip existing tasks

            if (existing.has(key)) {
                skipped++;

                console.log(
                    "Todoist: Already exists:",
                    item.content,
                    item.date
                );

                continue;
            }


            // Find the correct section for this subject

            const section = destination.sections.get(
                normalizeName(item.section)
            );

            if (!section) {
                skipped++;

                console.error(
                    `Todoist: Section "${item.section}" not found. Skipping:`,
                    item.content
                );

                continue;
            }


            // Create new task

            const payload = {
    content: item.content,
    description: item.description,

    due_datetime: item.date,

    project_id: destination.project_id,
    section_id: section.id,

    labels: [destination.label_name]
};

            await todoistRequest("/tasks", {
                method: "POST",
                body: JSON.stringify(payload)
            });


            // Register locally to prevent duplicates
            // within this same synchronization

            existing.add(key);

            created++;

            console.log(
                "Todoist: Created:",
                item.content,
                "| Section:",
                item.section,
                "| Date:",
                item.date
            );
        }


        console.log(
            `Todoist: Finished. ${created} created, ${skipped} skipped.`
        );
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
            TODOIST_TOKEN === "PASTE_YOUR_NEW_TODOIST_TOKEN_HERE"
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

    function verwerkMagister(data) {

        if (!data || !Array.isArray(data.Items)) return;

        const items = opslaan(data);

        scheduleTodoistSync(items);
    }


  // ==========================================
// INTERCEPT MAGISTER FETCH
// ==========================================

const oudeFetch = window.fetch;

window.fetch = function (...args) {

    const originalUrl = String(
        args[0]?.url || args[0] || ""
    );

    // Extend Magister appointments request

    if (originalUrl.includes("/afspraken")) {

        const extendedUrl = widenAfsprakenUrl(originalUrl);

        if (args[0] instanceof Request) {
            args[0] = new Request(extendedUrl, args[0]);
        } else {
            args[0] = extendedUrl;
        }
    }

    const resultaat = oudeFetch.apply(this, args);

    const url = String(
        args[0]?.url || args[0] || ""
    );

    if (url.includes("/afspraken")) {

        resultaat
            .then(response => {

                if (!response.ok) return;

                return response.clone()
                    .json()
                    .then(verwerkMagister);
            })
            .catch(error => {

                console.warn(
                    "Magister fetch processing error:",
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


XMLHttpRequest.prototype.open = function (method, url, ...args) {

    const extendedUrl = widenAfsprakenUrl(url);

    this.magisterUrl = extendedUrl;

    return oudeOpen.call(
        this,
        method,
        extendedUrl,
        ...args
    );
};


XMLHttpRequest.prototype.send = function (...args) {

    if (this.magisterUrl?.includes("/afspraken")) {

        this.addEventListener("load", () => {

            try {

                const data = this.responseType === "json"
                    ? this.response
                    : JSON.parse(this.responseText);

                verwerkMagister(data);

            } catch (error) {

                console.warn(
                    "Magister XHR processing error:",
                    error
                );
            }
        });
    }

    return oudeSend.apply(this, args);
};

})();
