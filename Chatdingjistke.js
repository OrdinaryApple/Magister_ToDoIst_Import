
// ==UserScript==
// @name         Magister naar Todoist
// @namespace    magister-todoist
// @version      1.0
// @description  Zet geselecteerd Magister-huiswerk klaar voor Todoist
// @match        *://*/magister/*
// @grant        GM_setClipboard
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    // Voorkom dat de knop dubbel verschijnt
    if (document.getElementById('magister-todoist-button')) return;

    const button = document.createElement('button');
    button.id = 'magister-todoist-button';
    button.textContent = '＋ Naar Todoist';

    Object.assign(button.style, {
        position: 'fixed',
        bottom: '24px',
        right: '24px',
        zIndex: '999999',
        padding: '13px 20px',
        border: 'none',
        borderRadius: '12px',
        background: '#e44332',
        color: 'white',
        fontSize: '15px',
        fontWeight: 'bold',
        cursor: 'pointer',
        boxShadow: '0 3px 12px #0004'
    });

    let selectedText = '';

    // Bewaar de selectie voordat je op de knop klikt
    button.addEventListener('mousedown', function (event) {
        event.preventDefault();
        selectedText = window.getSelection().toString().trim();
    });

    button.addEventListener('click', function () {
        if (!selectedText) {
            alert('Selecteer eerst een huiswerkopdracht op Magister.');
            return;
        }

        const task = prompt(
            'Controleer of verbeter de Todoist-taaknaam:',
            selectedText.replace(/\s+/g, ' ')
        );

        if (!task || !task.trim()) return;

        const due = prompt(
            'Wat is de deadline? Bijvoorbeeld: morgen om 10:00. Laat leeg als er geen deadline is.',
            ''
        );

        if (due === null) return;

        const taskText =
            task.trim() +
            (due.trim() ? ' ' + due.trim() : '') +
            ' #School @magister';

        GM_setClipboard(taskText);

        alert(
            'Huiswerk staat klaar op je klembord!\n\n' +
            'Je Todoist-invoer wordt nu geopend. Plak de tekst en bevestig de taak.'
        );

        window.open('https://todoist.com/app/inbox', '_blank');
    });

    document.body.appendChild(button);
})();
