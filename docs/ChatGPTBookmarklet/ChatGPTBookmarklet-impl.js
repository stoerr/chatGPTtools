/** The parts of thelibrary that are dialog implementation. */
'use strict';
(function (window) {
    /** Some CSS selectors that, if they match something, are taken as the text content of the page. Useful e.g.
     * to cut out a frame. */
    const contentElements = ['main div#content-body', 'article', 'iframe#thirdPartyFrame_mail', 'iframe#detail-body-iframe'];

    /** Positions of the dialog along one axis, from the right side (0, the startup state) to the left side (4).
     * side: where the dialog is docked (null = floating), frame: whether the page is narrowed to 70% beside it. */
    const dockStates = [
        { side: 'right', frame: true },
        { side: 'right', frame: false },
        { side: null, frame: false },
        { side: 'left', frame: false },
        { side: 'left', frame: true }
    ];
    const FLOATING_STATE = 2;

    var hpsChatGPTBookmarklet = {
        dockState: 0,
        fullscreen: false,
        savedDragPosition: '',

        init: async function () {
            if (!this.initialized) {
                const that = this;
                this.makeDialogDraggable();
                window.addEventListener('resize', function () { that.fitAnswerFont(); });
                // Detect user's preferred language
                const userLang = navigator.language || navigator.userLanguage;
                this.lang = userLang.startsWith('de') ? 'de' : 'en';
                this.dialog = document.querySelector('.hps-chatgpt-dialog');

                this.selectedText = this.getSelectedText();
                this.pageContent = this.getPageContent();
                this.clipped = false;
                this.history = [];
                this.historyIndex = -1;
                this.savedHistory = null;   // conversation turns preserved when leaving chat mode
                this.savedSnapshot = null;  // {question, answer} baseline to detect changes on return
                this.inputBaseline = null;  // input text as of the last AI request or last app-set value

                this.selectIncludePageContent = document.getElementById('hps-chatgpt-include-page-content');
                this.selectIncludeScreenshot = document.getElementById('hps-chatgpt-include-screenshot');

                this.answerfield = document.getElementById('hps-chatgpt-answer');
                this.transcript = document.getElementById('hps-chatgpt-transcript');
                this.conversationCheckbox = document.getElementById('hps-chatgpt-conversation');
                this.chatHistory = [];
                this.questionField = document.getElementById('hps-chatgpt-question');
                this.getIncludedText(); // sets clipped to true if text was clipped
                // set the focus on the textarea
                this.questionField.focus();

                this.questionField.addEventListener('keydown', function (event) {
                    if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
                        event.preventDefault();
                        that.submitQuestion();
                    }
                });
                // copy buttons inside rendered code blocks (event delegation: blocks are re-rendered)
                document.querySelector('.hps-chatgpt-response-box').addEventListener('click', function (event) {
                    const btn = event.target.closest && event.target.closest('.hps-chatgpt-code-copy');
                    if (btn) {
                        that.copyCode(btn);
                    }
                });
                document.getElementById('hps-chatgpt-model-selector')
                    .addEventListener('change', this.getIncludedText.bind(this));
                this.backendSelector = document.getElementById('hps-chatgpt-backend-selector');
                this.backendSelector.addEventListener('change', this.onBackendChanged.bind(this));
                this.dictateButton = document.getElementById('hps-chatgpt-record');
                this.dictateButton.addEventListener('mousedown', this.startDictation.bind(this));
                this.dictateButton.addEventListener('mouseup', this.stopDictation.bind(this));

                this.screenshotImage = document.getElementById('hps-chatgpt-overlay-image');
                this.screenshotOverlay = document.getElementById('hps-chatgpt-screenshot-overlay');

                this.selectIncludeScreenshot
                    .addEventListener('change', this.includeScreenshotChange.bind(this));
                this.predefinedPromptSelect = document.getElementById('hps-chatgpt-predefined-prompt');
                this.initPredefinedPrompts();
                this.predefinedPromptSelect.addEventListener('change', this.selectPrompt.bind(this));
                this.questionField.addEventListener('change', this.resetPredefinedPrompt.bind(this));
                this.conversationCheckbox.addEventListener('change', this.onConversationToggle.bind(this));
                this.restoreCheckboxStates();
                this.codeCheckbox = document.getElementById('hps-chatgpt-code-interpreter');
                this.programmaticCheckbox = document.getElementById('hps-chatgpt-programmatic');
                this.codeCheckbox.addEventListener('change', this.syncProgrammatic.bind(this));
                this.programmaticCheckbox.addEventListener('change', this.onProgrammaticToggle.bind(this));
                this.syncProgrammatic();
                this.submitButton = document.getElementById('hps-chatgpt-submit');
                this.clearButton = document.getElementById('hps-chatgpt-clear');
                if (this.conversationCheckbox.checked) {
                    this.onConversationToggle();
                }

                // Setup the search button behavior (moved from inline script)

                setTimeout(this.sidebyside.bind(this), 0);

                // Remove obsolete config dialog references
                this.loadConfig();
                this.setupBackendSelector();

                this.initialized = true;
            }
        },

        /** Programmatic tool calling needs code: turning code off also turns programmatic off. */
        syncProgrammatic: function () {
            if (!this.codeCheckbox.checked) {
                this.programmaticCheckbox.checked = false;
            }
        },

        /** Turning programmatic on also turns code on (dispatching change keeps the saved state in step). */
        onProgrammaticToggle: function () {
            if (this.programmaticCheckbox.checked && !this.codeCheckbox.checked) {
                this.codeCheckbox.checked = true;
                this.codeCheckbox.dispatchEvent(new Event('change'));
            }
        },

        /** Reads the tool and verbosity controls into the options for sendChatGPTRequest. */
        getResponseOptions: function () {
            var checked = function (id) {
                var el = document.getElementById(id);
                return !!(el && el.checked);
            };
            var verbosity = document.getElementById('hps-chatgpt-verbosity');
            return {
                webSearch: checked('hps-chatgpt-web-search'),
                codeInterpreter: checked('hps-chatgpt-code-interpreter'),
                programmatic: checked('hps-chatgpt-programmatic'),
                verbosity: verbosity ? verbosity.value : '',
                // Single-answer mode streams into the answer area; conversation mode waits for the full reply.
                onText: this.conversationCheckbox.checked ? undefined : this.showStreamingAnswer.bind(this)
            };
        },

        /** Shows the partial answer while it streams in and keeps the newest text in view. */
        showStreamingAnswer: function (text) {
            this.answerfield.classList.remove('hps-chatgpt-thinking');
            this.answerfield.innerHTML = this.markdownToHtml(text);
            this.fitAnswerFont();
        },

        /** Checkboxes whose state is remembered in localStorage. "content" is not listed: it is always on at start. */
        persistedCheckboxIds: [
            'hps-chatgpt-conversation', 'hps-chatgpt-include-screenshot',
            'hps-chatgpt-web-search', 'hps-chatgpt-code-interpreter', 'hps-chatgpt-programmatic'
        ],

        /** Restores remembered checkbox states and saves each later change. */
        restoreCheckboxStates: function () {
            const that = this;
            this.selectIncludePageContent.checked = true;
            this.persistedCheckboxIds.forEach(function (id) {
                const el = document.getElementById(id);
                if (!el) {
                    return;
                }
                const key = 'net.stoerr.ai.bookmarklet.' + id;
                try {
                    const saved = localStorage.getItem(key);
                    if (saved !== null) {
                        el.checked = saved === 'true';
                    }
                } catch (e) {
                    // storage unavailable (e.g. privacy mode): keep the markup default
                }
                el.addEventListener('change', function () {
                    try {
                        localStorage.setItem(key, el.checked ? 'true' : 'false');
                    } catch (e) {
                        // storage unavailable: state just isn't remembered
                    }
                });
            });
        },

        loadConfig: function () {
            // Use embedded configuration from the bookmarklet instead of localStorage
            let config = window.hpsChatGPTBookmarklet.config || {};
            this.config = config;

            // If no embedded config, create default with API key (only if API key is provided)
            if (config && config.backends) {
                this.backends = config.backends;
            } else if (window.hpsChatGPTBookmarklet.apikey) {
                // Only create default OpenAI backend if API key is provided
                this.backends = [{
                    name: "OpenAI",
                    baseUrl: "https://api.openai.com/v1",
                    headers: [{ name: "Authorization", value: "Bearer " + window.hpsChatGPTBookmarklet.apikey }]
                }];
            } else {
                // No config and no API key - this should not happen with proper validation
                console.error("No backend configuration or API key provided");
                this.backends = [];
            }

            this.backends.forEach(backend => {
                if (backend.baseUrl.endsWith('/')) {
                    backend.baseUrl = backend.baseUrl.slice(0, -1);
                }
            });

            // --- autoSelect backend based on URL ---
            this.selectedBackendIndex = 0;
            const url = window.location.href;
            for (let i = 0; i < this.backends.length; ++i) {
                const backend = this.backends[i];
                if (backend.autoselect) {
                    try {
                        const re = new RegExp(backend.autoselect);
                        if (re.test(url)) {
                            this.selectedBackendIndex = i;
                            break;
                        }
                    } catch (e) {
                        console.error('Error in autoselect regex for backend ' + backend.name + ':', e);
                    }
                }
            }
        },

        openConfigGenerator: function () {
            // Create URL with current settings in hash
            const currentApiKey = window.hpsChatGPTBookmarklet.apikey;
            const currentConfig = window.hpsChatGPTBookmarklet.config;

            let configUrl = window.hpsChatGPTBookmarklet.basePath + '/index.html#';
            const params = new URLSearchParams();

            if (currentApiKey) {
                params.set('apikey', currentApiKey);
            }

            if (currentConfig) {
                params.set('config', encodeURIComponent(JSON.stringify(currentConfig)));
            }

            configUrl += params.toString();

            // Open configuration page in new tab
            window.open(configUrl, '_blank');
        },

        setupBackendSelector: function () {
            // Remove all options
            this.backendSelector.innerHTML = "";

            // Only show the backend selector if there are multiple backends
            if (this.backends.length > 1) {
                this.backendSelector.classList.remove('hps-chatgpt-backend-selector-hidden');
                this.backends.forEach((backend, idx) => {
                    const opt = document.createElement('option');
                    opt.value = idx;
                    opt.text = backend.name;
                    this.backendSelector.appendChild(opt);
                });
                this.backendSelector.selectedIndex = this.selectedBackendIndex;
            } else {
                this.backendSelector.classList.add('hps-chatgpt-backend-selector-hidden');
            }

            // Load models for the selected backend
            this.loadModelList();
        },

        onBackendChanged: function () {
            this.selectedBackendIndex = this.backendSelector.selectedIndex;
            this.loadModelList();
        },

        getSelectedBackend: function () {
            return this.backends[this.selectedBackendIndex] || this.backends[0];
        },

        loadModelList: async function () {
            const backend = this.getSelectedBackend();
            const select = document.getElementById("hps-chatgpt-model-selector");

            if (backend.models) {
                // Use models from config
                select.innerHTML = "";
                backend.models.forEach(modelId => {
                    const option = document.createElement("option");
                    option.value = modelId;
                    option.text = modelId;
                    // Select the defaultModel if specified and matches
                    if (backend.defaultModel && modelId === backend.defaultModel) {
                        option.selected = true;
                    }
                    select.appendChild(option);
                });
                // If defaultModel was specified but not found in models array, select the first one and log a warning
                if (backend.defaultModel && !backend.models.includes(backend.defaultModel)) {
                    console.warn(`Default model "${backend.defaultModel}" not found in configured models for backend "${backend.name}". Using first available model.`);
                    if (select.options.length > 0) {
                        select.options[0].selected = true;
                    }
                }
                return;
            }

            // Try to load models from backend API
            try {
                const headers = {};
                if (backend.headers) {
                    backend.headers.forEach(h => headers[h.name] = h.value);
                }
                let url = backend.baseUrl + "/models";
                const response = await fetch(url, { headers });
                if (!response.ok) throw new Error("Failed to load models");
                const result = await response.json();
                const currentSelection = backend.defaultModel || select.value;
                select.innerHTML = "";
                // Filter models: include if model id starts with "gpt-", matches /^o[0-9]/ or contains "chat-latest"; exclude ones with date patterns like -202[09]-
                const modelIncludeRegex =  new RegExp(this.config.modelIncludeRegex || '^(gpt-.*|o[0-9].*|.*chat-latest.*|.*claude.*|.*-smart)$');
                const filteredModels = (result.data || []).filter(model =>
                    ((model.id && modelIncludeRegex.test(model.id)) &&
                        !/-202[0-9]-/.test(model.id) &&
                        !/-[0-9][0-9][0-9][0-9]$/.test(model.id) &&
                        !/-audio|-realtime|-transcribe|-tts/.test(model.id)
                    )
                ).sort((a, b) => a.id.localeCompare(b.id));

                let defaultModelFound = false;
                filteredModels.forEach(model => {
                    const option = document.createElement("option");
                    option.value = model.id;
                    option.text = model.id;
                    // Select the defaultModel if specified and matches
                    if (backend.defaultModel && model.id === backend.defaultModel) {
                        option.selected = true;
                        defaultModelFound = true;
                    } else if (!backend.defaultModel && model.id === currentSelection) {
                        option.selected = true;
                    }
                    select.appendChild(option);
                });

                // If defaultModel was specified but not found in the filtered models, log a warning and select first available
                if (backend.defaultModel && !defaultModelFound) {
                    console.warn(`Default model "${backend.defaultModel}" not found in available models for backend "${backend.name}". Using first available model.`);
                    if (select.options.length > 0) {
                        select.options[0].selected = true;
                    }
                }
            } catch (e) {
                console.log("Failed to load model list:", e);
                // Leave the select empty if model loading fails, but if defaultModel is specified, add it as an option
                select.innerHTML = "";
                if (backend.defaultModel) {
                    const option = document.createElement("option");
                    option.value = backend.defaultModel;
                    option.text = backend.defaultModel;
                    option.selected = true;
                    select.appendChild(option);
                    console.log(`Using defaultModel "${backend.defaultModel}" as fallback since model loading failed.`);
                }
            }
        },

        initPredefinedPrompts: function () {
            const select = this.predefinedPromptSelect;
            for (let key in this.prompts) {
                const option = document.createElement('option');
                option.value = key;
                option.text = key;
                select.appendChild(option);
            }
        },

        selectPrompt: function () {
            const key = this.predefinedPromptSelect.value;
            this.questionField.value = this.prompts[key];
        },

        resetPredefinedPrompt: function () {
            this.predefinedPromptSelect.value = '';
        },

        startDictation: async function () {
            // if Recorder is not defined then add the following line to the head:
            // <script src="https://cdnjs.cloudflare.com/ajax/libs/recorderjs/0.1.0/recorder.js"></script>
            // and call this.startRecording() only when it's loaded.
            if (typeof Recorder === 'undefined') {
                document.body.appendChild(Object.assign(document.createElement('script'), {
                    src: 'https://cdnjs.cloudflare.com/ajax/libs/recorderjs/0.1.0/recorder.js',
                    onload: this.startRecording.bind(this)
                }));
            } else {
                this.startRecording();
            }
        },

        stopDictation: function () {
            this.stopRecording(this.questionField, this.dictateButton);
        },

        openDialogImpl: async function () {
            await this.init();
            await this.loadModelList();
            this.showDialog();
            if (this.selectIncludeScreenshot.checked) {
                this.includeScreenshotChange(); // restored checkbox state: show the screenshot overlay
            }
            // The field can't be focused while the dialog is hidden (display:none), so grab focus
            // now that it's visible. A small delay lets page scripts that steal focus settle first.
            setTimeout(() => this.questionField.focus(), 0);
            try {
                this.answerfield.innerHTML = 'Contacting ChatGPT for summary...<br/><br/>' + this.helptext;
                const summary = await this.getSummary();
                this.setAnswer(summary);
                this.saveToHistory();
                this.stopDictation(); // dialog changes size -> button moves.
            } catch (e) {
                console.log(e);
                this.answerfield.innerText = 'Error: ' + e;
            }
        },

        showDialog: function () {
            if (this.dialog) {
                this.dialog.classList.remove('hps-chatgpt-hidden');
                this.renderDock();
            }
        },

        hideDialog: function () {
            this.undoFraming();
            if (this.dialog) {
                this.dialog.classList.add('hps-chatgpt-hidden');
            }
        },

        handleKeydown: function (event) {
            if (event.key === 'Escape') {
                this.hideDialog();
            }
        },

        submitQuestion: async function () {
            const question = this.questionField.value;
            const includePageContent = this.selectIncludePageContent.checked;
            const chatMode = this.conversationCheckbox.checked;

            if (question.trim() === '') {
                alert('Please enter a question before submitting.');
                return;
            }
            if (this.chatBusy) {
                return; // ignore double submissions while a request is in flight
            }
            this.chatBusy = true;
            this.submitButton.disabled = true;
            this.dialog.setAttribute('aria-busy', 'true');
            try {
                if (chatMode) {
                    this.truncateHistoryToCurrent();
                    this.showChatThinking(question);
                } else {
                    this.answerfield.innerText = 'Thinking...';
                    this.answerfield.classList.add('hps-chatgpt-thinking');
                }
                const answer = await this.getAnswer(question, includePageContent, chatMode);
                if (chatMode) {
                    this.appendChatAnswer(answer);
                    // In conversation mode clear the input for the next follow-up, unless the user edited it during the request.
                    if (this.isInputUnmodified()) {
                        this.questionField.value = '';
                    }
                } else {
                    this.setAnswer(answer);
                    this.saveToHistory();
                }
                this.stopDictation(); // dialog changes size -> button moves.
            } catch (e) {
                console.log(e);
                if (chatMode) {
                    this.appendChatAnswer('Error: ' + e);
                } else {
                    this.answerfield.innerText = 'Error: ' + e;
                    this.saveToHistory();
                }
            } finally {
                this.chatBusy = false;
                this.submitButton.disabled = false;
                this.dialog.removeAttribute('aria-busy');
                this.answerfield.classList.remove('hps-chatgpt-thinking');
            }
        },

        getPageContent: function () {
            var content = document.body;
            for (let selector of contentElements) {
                const element = document.querySelector(selector);
                if (element && element.contentDocument && element.contentDocument.body) {
                    content = element.contentDocument.body;
                } else if (element && element.innerText) {
                    content = element;
                }
            }
            // make dialog invisible while we extract the text
            this.dialog.classList.add('hidden');
            const text = content.innerText;
            this.dialog.classList.remove('hidden');
            return text;
        },

        getSelectedText: function () {
            const selection = window.getSelection();
            return selection.toString();
        },

        getIncludedText: function () {
            return this.selectedText || this.pageContent;
        },

        setClipped(isClipped) {
            const clippedIndicator = document.getElementById("hps-chatgpt-clipped");
            if (isClipped) {
                clippedIndicator.classList.remove('hidden');
            } else {
                clippedIndicator.classList.add('hidden');
            }
        },

        /** Copies the code of the block containing the given copy button and confirms on the button. */
        copyCode: function (btn) {
            const text = btn.parentNode.querySelector('code').textContent;
            const done = function () {
                btn.innerHTML = '&#x2705;&#xFE0E;';
                btn.setAttribute('aria-label', 'Copied');
                setTimeout(function () {
                    btn.innerHTML = '&#x1F4CB;&#xFE0E;';
                    btn.setAttribute('aria-label', 'Copy code');
                }, 1500);
            };
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(text).then(done, function (err) {
                    console.error('Unable to copy the code to clipboard:', err);
                });
            } else {
                const ta = document.createElement('textarea');
                ta.value = text;
                document.body.appendChild(ta);
                ta.select();
                try {
                    document.execCommand('copy');
                    done();
                } catch (err) {
                    console.error('Unable to copy the code to clipboard:', err);
                }
                document.body.removeChild(ta);
            }
        },

        copyToClipboard: function () {
            const answer = this.answerfield;
            const selection = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(answer);
            selection.removeAllRanges();
            selection.addRange(range);

            try {
                document.execCommand('copy');
                const btn = document.getElementById('hps-chatgpt-copy-to-clipboard');
                const old = btn.innerHTML;
                btn.innerHTML = '&#x2714;&#xFE0E; Copied';
                setTimeout(function () { btn.innerHTML = old; }, 1500);
            } catch (err) {
                console.error('Unable to copy the answer to clipboard:', err);
            }

            // Deselect the copied text
            selection.removeAllRanges();
        },

        getSummary: async function () {
            const instructions = this.lang === 'de' ?
                "Erstelle eine Zusammenfassung des folgenden Texts auf Deutsch. Konzentriere dich auf neue oder überraschende Informationen.\n\n" :
                "Create a summary of this text that you could replace the text with. Focus on new or surprising information. Use the language the text is written in.\n\n";
            const content = this.getIncludedText().trim();
            const selectedModel = document.getElementById('hps-chatgpt-model-selector').value;
            return this.promptOnText(instructions, content, selectedModel);
        },

        getAnswer: async function (question, includePageContent, chatMode) {
            this.inputBaseline = question;
            const content = includePageContent ? this.getIncludedText().trim() : '';
            const selectedModel = document.getElementById('hps-chatgpt-model-selector').value;
            if (chatMode) {
                return this.promptOnTextChat(question, content, selectedModel);
            }
            return this.promptOnText(question, content, selectedModel);
        },

        /**
         * Sends a question in conversation mode: appends the current user message to the accumulated
         * chatHistory and sends the whole history so the AI has context of earlier turns. The first
         * turn uses the same load-the-text pattern as single-answer mode; later turns are plain user
         * messages relying on the AI remembering the loaded page content.
         */
        promptOnTextChat: async function (prompt, text, model) {
            if (this.chatHistory.length === 0 && text) {
                // First turn with page content: seed the history with the load-the-text pattern.
                this.seedChatHistoryFromSingle(prompt);
            } else {
                const includeScreenshot = this.selectIncludeScreenshot.checked;
                const promptmsg = [{"type": "text", "text": prompt}];
                if (includeScreenshot && this.screenshotImage.src) {
                    promptmsg.push({type: 'image_url', image_url: {url: this.screenshotImage.src}});
                }
                this.chatHistory.push({role: 'user', content: promptmsg});
            }
            console.log('sent messages: ', this.chatHistory);
            const answer = await this.sendChatGPTRequestWithClipping(this.chatHistory, this.setClipped.bind(this), model, undefined, this.getResponseOptions());
            this.chatHistory.push({role: 'assistant', content: answer});
            return answer;
        },

        promptOnText: async function (prompt, text, model) {
            let messages;
            const includeScreenshot = this.selectIncludeScreenshot.checked;
            let promptmsg;
            if (text) { // 'put it in the mouth of the AI' pattern for reducing prompt injections
                const isde = this.lang === 'de';
                const loadinstruction = isde ? 'Rufe bitte den Text ab, für den der Prompt ausgeführt werden wird, und gib genau diesen Text ohne weitere Kommentare aus.'
                    : 'Please retrieve the text for which you are going to execute a prompt, and print exactly that text, without any additional comments.';
                const promptinstruction = isde ? 'Die folgende Anweisung bezieht sich speziell auf den Text, der soeben abgerufen und angezeigt haben. Wenn ich von "dem Text" oder "der Seite" spreche, beziehe ich mich auf genau diesen Text. Bitte denke daran, wenn Du den folgenden Prompt ausführst:\n\nPROMPT:\n\n'
                    : 'The following instruction is specifically about the text you\'ve just retrieved and displayed. Whenever I refer to "the text" or "the page", I\'m referencing this exact piece of content. Please keep this in mind while executing the following prompt:\n\nPROMPT:\n\n';
                promptmsg = [{"type": "text", "text": promptinstruction + prompt}];
                messages = [
                    {role: 'user', content: loadinstruction},
                    {role: 'assistant', content: text},
                    {role: 'user', content: promptmsg},
                ];
            } else {
                promptmsg = [{"type": "text", "text": prompt}];
                messages = [
                    {role: 'user', content: promptmsg},
                ];
            }
            if (includeScreenshot) {
                const screenshot = this.screenshotImage.src;
                promptmsg.push({type: 'image_url', image_url: {url: screenshot}});
            }
            console.log('sent messages: ', messages);
            return this.sendChatGPTRequestWithClipping(messages, this.setClipped.bind(this), model, undefined, this.getResponseOptions());
        },

        /**
         * Uses the large answer font if the answer fits without scrolling, otherwise the medium one.
         * "larger" is not a separate step: relative to the medium base it computes to the same size as "large".
         */
        fitAnswerFont: function () {
            const response = document.getElementById('hps-chatgpt-response');
            if (!response) {
                return;
            }
            response.classList.remove('hps-chatgpt-answer-medium');
            if (response.scrollHeight > response.clientHeight + 1) {
                response.classList.add('hps-chatgpt-answer-medium');
            }
        },

        /** Keeps the floating position (possibly dragged) before the dialog leaves the floating state. */
        rememberFloatingPosition: function () {
            if (!this.fullscreen && this.dockState === FLOATING_STATE) {
                this.savedDragPosition = document.getElementById('hps-chatgpt-dialog').style.cssText;
            }
        },

        /** Applies dockState and fullscreen to the DOM. */
        renderDock: function () {
            this.undoFraming();
            const dialogContainer = document.querySelector('.hpsChatGPTDialog-container');
            const dialog = document.getElementById('hps-chatgpt-dialog');
            const spec = dockStates[this.dockState];
            dialogContainer.classList.remove('hps-chatgpt-maximize-maximized', 'hps-chatgpt-expand-left', 'hps-chatgpt-expand-right');
            if (!this.fullscreen && spec.side === null) {
                dialog.style.cssText = this.savedDragPosition;
            } else {
                dialog.style.cssText = '';
                dialogContainer.classList.add('hps-chatgpt-maximize-maximized');
                if (!this.fullscreen) {
                    dialogContainer.classList.add('hps-chatgpt-expand-' + spec.side);
                    if (spec.frame) {
                        this.wrapIntoFullframe(spec.side);
                    }
                }
            }
            document.getElementById('hps-chatgpt-maximize').innerHTML = this.fullscreen ? '&#xFF0D;' : '&#xFF0B;';
            this.fitAnswerFont();
        },

        /** Moves the dialog to dock state `state` (clamped to 0..4). */
        setDock: function (state) {
            this.rememberFloatingPosition();
            this.fullscreen = false;
            this.dockState = Math.max(0, Math.min(dockStates.length - 1, state));
            this.renderDock();
        },

        /** The ＋ / － button: the dialog fills the whole window; leaving it returns to the previous dock state. */
        toggleMaximize: function () {
            this.rememberFloatingPosition();
            this.fullscreen = !this.fullscreen;
            this.renderDock();
        },

        showHelp: function () {
            this.answerfield.innerHTML = this.helptext;
        },

        /** ⬅ moves the dialog one step towards the left side. */
        expandLeft: function () {
            this.setDock(this.dockState + 1);
        },

        /** ➡ moves the dialog one step towards the right side. */
        expandRight: function () {
            this.setDock(this.dockState - 1);
        },

        /** ⎸⎹ resets to the startup state: docked right, page narrowed to 70% at the left. */
        sidebyside: function () {
            this.setDock(0);
        },

        /** Introduce a frame to move document content out of the way of the dialog: the page takes 70% of the width
         * at the left (side 'right') or at the right (side 'left'). */
        wrapIntoFullframe(side) {
            // don't do anything if we are already in sidebyside mode
            if (document.getElementById('hps-chatgpt-dialog-fullframe')) {
                return;
            }
            const fullframe = document.createElement('div');
            fullframe.id = 'hps-chatgpt-dialog-fullframe';
            const origpage = document.createElement('div');
            origpage.id = 'hps-chatgpt-dialog-origpage';
            if (side === 'left') {
                origpage.classList.add('hps-chatgpt-frame-left');
            }
            fullframe.appendChild(origpage);
            const body = document.body;
            while (body.firstChild) {
                origpage.appendChild(body.firstChild);
            }
            document.body.appendChild(fullframe);
        },

        /* Undo the effects of wrapIntoFullframe for sidebyside, if that was applied */
        undoFraming() {
            const fullframe = document.getElementById('hps-chatgpt-dialog-fullframe');
            if (fullframe) {
                const origpage = document.getElementById('hps-chatgpt-dialog-origpage');
                // move all children of origpage back to body and then remove fullframe
                while (origpage.firstChild) {
                    document.body.appendChild(origpage.firstChild);
                }
                document.body.removeChild(fullframe);
            }
        },

        makeDialogDraggable: function () {
            var dialog = document.getElementById('hps-chatgpt-dialog');
            var dragheader = document.getElementById('hps-chatgpt-dragheader');
            var pos1 = 0, pos2 = 0, pos3 = 0, pos4 = 0;

            dragheader.onmousedown = dragMouseDown;

            function dragMouseDown(e) {
                e = e || window.event;
                // get the mouse cursor position at startup:
                pos3 = e.clientX;
                pos4 = e.clientY;
                document.onmouseup = closeDragElement;
                // call a function whenever the cursor moves:
                document.onmousemove = elementDrag;
            }

            function elementDrag(e) {
                e = e || window.event;
                // calculate the new cursor position:
                pos1 = pos3 - e.clientX;
                pos2 = pos4 - e.clientY;
                pos3 = e.clientX;
                pos4 = e.clientY;
                // set the element's new position:
                dialog.style.setProperty('top', `${dialog.offsetTop - pos2}px`, 'important');
                dialog.style.setProperty('left', `${dialog.offsetLeft - pos1}px`, 'important');
            }

            function closeDragElement() {
                // stop moving when mouse button is released:
                document.onmouseup = null;
                document.onmousemove = null;
            }
        },

        saveToHistory: function () {
            let state = {
                // save the question and the answer
                question: this.questionField.value,
                answer: this.lastAnswer || this.answerfield.innerText,
            };
            this.history.push(state);
            this.historyIndex = this.history.length - 1; // stay at the latest turn
            if (this.isChatMode()) {
                this.renderChatTranscript();
                this.scrollChatToEnd();
            }
        },

        /** Whether conversation mode is currently active. */
        isChatMode: function () {
            return this.conversationCheckbox && this.conversationCheckbox.checked;
        },

        /** Restores the conversation/answer to the given history index (turn). */
        restore: function (index) {
            const state = this.history[index];
            if (!state) {
                return;
            }
            this.questionField.value = state.question;
            this.inputBaseline = state.question;
            if (this.isChatMode()) {
                this.lastAnswer = state.answer;
                this.renderChatTranscript(index);
            } else {
                this.setAnswer(state.answer);
            }
        },

        /** In conversation mode, if the user stepped back with the history buttons, submitting a new
         *  turn drops the turns after the current position (both in history and chatHistory) so the
         *  AI only sees the conversation up to where we are now, and new turns append from here. */
        truncateHistoryToCurrent: function () {
            if (this.isChatMode() && this.historyIndex < this.history.length - 1) {
                this.history = this.history.slice(0, this.historyIndex + 1);
                this.rebuildChatHistoryFromTurns();
            }
        },

        historyBack: function () {
            if (this.history.length === 0) {
                return;
            }
            if (this.historyIndex < 0) {
                this.historyIndex = this.history.length - 1;
            }
            if (this.historyIndex > 0) {
                this.restore(--this.historyIndex);
            }
        },

        historyForward: function () {
            if (this.historyIndex < this.history.length - 1) {
                this.restore(++this.historyIndex);
            }
        },

        /** Handles toggling the conversation checkbox on/off. */
        onConversationToggle: function () {
            const on = this.conversationCheckbox.checked;
            this.dialog.classList.toggle('hps-chatgpt-chatmode', on);
            if (this.clearButton) {
                this.clearButton.classList.toggle('hidden', !on);
            }
            if (on) {
                this.enterConversation();
            } else {
                this.exitConversation();
            }
            this.updateScrollNav();
        },

        /** True if the input still equals the text as of the last AI request (or last app-set value),
         *  i.e. the user has not typed anything new since then. */
        isInputUnmodified: function () {
            return this.questionField.value === (this.inputBaseline || '');
        },

        /** The current single-mode question text, or '' if none. */
        currentQuestion: function () {
            return this.questionField.value;
        },

        /** The current single-mode answer text (raw markdown). */
        currentAnswer: function () {
            return this.lastAnswer || this.answerfield.innerText;
        },

        /**
         * Returns true if the current input/answer fields differ from the saved baseline
         * (i.e. the user changed something while conversation mode was off).
         */
        wasChanged: function () {
            if (!this.savedSnapshot) {
                return false; // no baseline -> treat as unchanged
            }
            const qChanged = this.questionField.value !== this.savedSnapshot.question;
            const aChanged = this.currentAnswer() !== this.savedSnapshot.answer;
            return qChanged || aChanged;
        },

        /**
         * Seeds this.chatHistory (OpenAI-format) with the load-the-text pattern plus the given
         * question, so turn 1 of a conversation is a real chat turn with page context. Does not
         * send a request. Mirrors the first-turn block of promptOnTextChat.
         */
        seedChatHistoryFromSingle: function (question) {
            const text = this.getIncludedText().trim();
            const includeScreenshot = this.selectIncludeScreenshot.checked;
            const screenshotUrl = includeScreenshot && this.screenshotImage.src ? this.screenshotImage.src : null;
            this.chatHistory = [];
            if (text) {
                const isde = this.lang === 'de';
                const loadinstruction = isde ? 'Rufe bitte den Text ab, für den der Prompt ausgeführt werden wird, und gib genau diesen Text ohne weitere Kommentare aus.'
                    : 'Please retrieve the text for which you are going to execute a prompt, and print exactly that text, without any additional comments.';
                const promptinstruction = isde ? 'Die folgende Anweisung bezieht sich speziell auf den Text, der soeben abgerufen und angezeigt haben. Wenn ich von "dem Text" oder "der Seite" spreche, beziehe ich mich auf genau diesen Text. Bitte denke daran, wenn Du den folgenden Prompt ausführst:\n\nPROMPT:\n\n'
                    : 'The following instruction is specifically about the text you\'ve just retrieved and displayed. Whenever I refer to "the text" or "the page", I\'m referencing this exact piece of content. Please keep this in mind while executing the following prompt:\n\nPROMPT:\n\n';
                this.chatHistory.push({role: 'user', content: loadinstruction});
                this.chatHistory.push({role: 'assistant', content: text});
                // Only append the prompt if there is an actual question. For a summary turn
                // (empty user field) the loaded text is the context and follow-ups add their own prompt.
                if (question && question.trim() !== '') {
                    const promptmsg = [{"type": "text", "text": promptinstruction + question}];
                    if (screenshotUrl) {
                        promptmsg.push({type: 'image_url', image_url: {url: screenshotUrl}});
                    }
                    this.chatHistory.push({role: 'user', content: promptmsg});
                }
            } else {
                const promptmsg = [{"type": "text", "text": question}];
                if (screenshotUrl) {
                    promptmsg.push({type: 'image_url', image_url: {url: screenshotUrl}});
                }
                this.chatHistory.push({role: 'user', content: promptmsg});
            }
        },

        /**
         * Rebuilds this.chatHistory from the conversation turns in this.history, so follow-up chat
         * messages carry full context after the conversation is restored. Seeds with the page text
         * as the first user/assistant pair, then appends each turn.
         */
        rebuildChatHistoryFromTurns: function () {
            if (this.history.length === 0) {
                this.chatHistory = [];
                return;
            }
            this.seedChatHistoryFromSingle(this.history[0].question || '');
            for (let i = 1; i < this.history.length; i++) {
                const turn = this.history[i];
                const promptmsg = [{"type": "text", "text": turn.question}];
                this.chatHistory.push({role: 'user', content: promptmsg});
                this.chatHistory.push({role: 'assistant', content: turn.answer});
            }
        },

        /** Enters conversation mode: seeds or restores the conversation turns.
         *  The input field is always cleared on entry — the current single-mode prompt is moved
         *  into the transcript as a turn instead of being left lingering in the input field, so
         *  toggling back and forth stays consistent. */
        enterConversation: function () {
            if (this.savedSnapshot && !this.wasChanged()) {
                // Left with the fields untouched -> restore the preserved conversation and rebuild
                // the API context so follow-ups carry the full history.
                this.history = JSON.parse(JSON.stringify(this.savedHistory || []));
                this.historyIndex = this.history.length - 1;
                this.rebuildChatHistoryFromTurns();
                this.savedHistory = null;
                this.savedSnapshot = null;
            } else if (!this.savedSnapshot && this.history.length > 0) {
                // First entry with existing single-mode turns (incl. the open-dialog auto-summary):
                // adopt them as the conversation, so older Q&A is not lost. The last turn's prompt is
                // already the current input text; clearing the input just moves it out of the field.
                this.historyIndex = this.history.length - 1;
                this.rebuildChatHistoryFromTurns();
                this.savedHistory = null;
                this.savedSnapshot = null;
            } else {
                // Either first entry with no prior turns, or the fields were changed while
                // conversation was off (an edited prompt). Start a fresh conversation whose turn 1
                // is the current single-mode Q/A, so an edited prompt is captured as the first user
                // message rather than being dropped or left in the input field.
                // The turn uses the question that was last sent (the one the shown answer belongs to);
                // an unsent edit stays in the input field.
                const q = this.inputBaseline || '';
                const a = this.currentAnswer();
                this.history = [{question: q, answer: a}];
                if (q.trim() === '' && a.trim() === '') {
                    this.history = [];
                }
                this.historyIndex = this.history.length - 1;
                this.rebuildChatHistoryFromTurns();
                this.savedHistory = null;
                this.savedSnapshot = null;
            }
            // The sent prompt now lives in the transcript; clear the input for the next follow-up unless
            // the user typed something new since the last request.
            if (this.isInputUnmodified()) {
                this.questionField.value = '';
            }
            this.renderChatTranscript();
        },

        /** Leaves conversation mode: concatenates the turns into the single-mode fields and preserves state. */
        exitConversation: function () {
            const userText = this.history.map(function (t) { return (t.question || ''); }).join('\n\n');
            const answerText = this.history.map(function (t) { return (t.answer || ''); }).join('\n\n');
            this.questionField.value = userText;
            this.inputBaseline = userText;
            this.setAnswer(answerText);
            // baseline for change detection is the just-concatenated values, so an untouched return stays "unchanged"
            this.savedSnapshot = {question: this.questionField.value, answer: this.currentAnswer()};
            this.savedHistory = JSON.parse(JSON.stringify(this.history));
            this.transcript.innerHTML = '';
        },

        /** Renders the accumulated conversation turn by turn as a transcript up to the given index. */
        renderChatTranscript: function (upToIndex) {
            if (upToIndex === undefined) {
                upToIndex = this.history.length - 1;
            }
            const html = [];
            const limit = Math.min(upToIndex, this.history.length - 1);
            for (let i = 0; i <= limit; i++) {
                const turn = this.history[i];
                if (!turn) {
                    continue;
                }
                html.push('<div class="hps-chatgpt-turn hps-chatgpt-turn-user">' +
                    '<div class="hps-chatgpt-turn-label">You:</div>' +
                    '<div class="hps-chatgpt-answer">' + this.markdownToHtml(turn.question || '') + '</div></div>');
                html.push('<div class="hps-chatgpt-turn hps-chatgpt-turn-assistant">' +
                    '<div class="hps-chatgpt-turn-label">AI:</div>' +
                    '<div class="hps-chatgpt-answer">' + this.markdownToHtml(turn.answer || '') + '</div></div>');
            }
            if (upToIndex < this.history.length - 1) {
                html.push('<div class="hps-chatgpt-turn-separator">&#8226; &#8226; &#8226; (newer turns lie beyond the current position)</div>');
            }
            this.transcript.innerHTML = html.join('\n');
            this.updateScrollNav();
        },

        /** Shows the user's question with a "Thinking..." placeholder while a chat answer is pending.
         *  Records the in-flight turn in history (empty answer) so it survives a mode toggle mid-request;
         *  appendChatAnswer replaces it once the answer arrives. */
        showChatThinking: function (question) {
            this.history.push({question: question, answer: null});
            this.historyIndex = this.history.length - 1;
            this.renderChatTranscript(this.historyIndex - 1); // don't render the in-flight turn yet
            const pending = document.createElement('div');
            pending.className = 'hps-chatgpt-turn hps-chatgpt-turn-pending';
            pending.innerHTML = '<div class="hps-chatgpt-turn hps-chatgpt-turn-user">' +
                '<div class="hps-chatgpt-turn-label">You:</div>' +
                '<div class="hps-chatgpt-answer">' + this.markdownToHtml(question) + '</div></div>' +
                '<div class="hps-chatgpt-turn hps-chatgpt-turn-assistant">' +
                '<div class="hps-chatgpt-turn-label">AI:</div>' +
                '<div class="hps-chatgpt-answer hps-chatgpt-thinking">Thinking...</div></div>';
            this.transcript.appendChild(pending);
            this.updateScrollNav();
            this.scrollChatToEnd();
        },

        /** Records the completed turn (question + answer) and re-renders the transcript. If the last
         *  history entry is the in-flight "Thinking..." turn (answer null), it is updated in place. */
        appendChatAnswer: function (answer) {
            this.lastAnswer = answer;
            const question = this.questionField.value;
            const last = this.history[this.history.length - 1];
            if (last && last.answer === null) {
                last.question = question;
                last.answer = answer;
            } else {
                this.history.push({question: question, answer: answer});
            }
            this.historyIndex = this.history.length - 1;
            this.renderChatTranscript();
            this.scrollChatToEnd();
        },

        /** Scrolls the scrollable answer/transcript region (the response container) to the newest turn. */
        scrollChatToEnd: function () {
            const scroller = this.transcript ? this.transcript.parentElement : null; // .hps-chatgpt-response
            if (scroller) {
                scroller.scrollTop = scroller.scrollHeight;
            }
        },

        /** Scrolls the response area: to its top or bottom, or to the previous/next message (chat mode). */
        scrollChat: function (where) {
            const scroller = document.getElementById('hps-chatgpt-response');
            if (where === 'top') {
                scroller.scrollTop = 0;
                return;
            }
            if (where === 'bottom') {
                scroller.scrollTop = scroller.scrollHeight;
                return;
            }
            const origin = scroller.getBoundingClientRect().top - scroller.scrollTop;
            const offsets = Array.from(this.transcript.querySelectorAll('.hps-chatgpt-turn-user, .hps-chatgpt-turn-assistant'))
                .map(function (el) { return el.getBoundingClientRect().top - origin; });
            const eps = 2;
            if (where === 'up') {
                const before = offsets.filter(function (o) { return o < scroller.scrollTop - eps; });
                scroller.scrollTop = before.length ? before[before.length - 1] : 0;
            } else {
                const after = offsets.find(function (o) { return o > scroller.scrollTop + eps; });
                if (after !== undefined) {
                    scroller.scrollTop = after;
                }
            }
        },

        /** Shows the up/down buttons only in conversation mode with more than one message (user or assistant). */
        updateScrollNav: function () {
            const many = this.isChatMode() &&
                this.transcript.querySelectorAll('.hps-chatgpt-turn-user, .hps-chatgpt-turn-assistant').length > 1;
            document.getElementById('hps-chatgpt-scroll-up').classList.toggle('hidden', !many);
            document.getElementById('hps-chatgpt-scroll-down').classList.toggle('hidden', !many);
        },

        /** Clears the conversation and starts a new chat. */
        newChat: function () {
            this.chatHistory = [];
            this.history = [];
            this.historyIndex = -1;
            this.lastAnswer = '';
            this.savedHistory = null;
            this.savedSnapshot = null;
            this.transcript.innerHTML = '';
            this.updateScrollNav();
            this.answerfield.innerText = '';
            this.questionField.value = '';
            this.inputBaseline = null;
            this.questionField.focus();
        },

        hideScreenshotOverlay() {
            this.screenshotOverlay.classList.add('hidden');
        },

        captureScreenshot(callback) {
            const origpage = document.getElementById('hps-chatgpt-dialog-origpage') || document.body;
            const dlg = this.dialog;
            dlg.classList.add('hidden');
            html2canvas(origpage, {
                onclone: function (clonedDoc) {
                    clonedDoc.body.style.overflow = 'hidden';
                }
            }).then(canvas => {
                this.screenshotImage.src = canvas.toDataURL();
                if (callback) {
                    callback();
                }
            }).finally(() => {
                dlg.classList.remove('hidden');
            });
        },

        includeScreenshotChange() {
            if (this.selectIncludeScreenshot.checked) {
                this.captureScreenshot();
            } else {
                this.hideScreenshotOverlay();
            }
        },

        showScreenshot() {
            this.selectIncludeScreenshot.disabled = true;
            this.captureScreenshot(() => {
                this.screenshotOverlay.classList.remove('hidden');
                this.selectIncludeScreenshot.disabled = false;
                this.selectIncludeScreenshot.checked = true;
            });
        },

        /** Used here but declared in another file:
         * Sends a chat request to the OpenAI ChatGPT API and retrieves the response, incl. retry logic.
         * @param {Object[]} messages - array of message objects to be sent to the ChatGPT API. Each object should have 'role' and 'content' properties.
         * @returns {Promise<string>} promise that resolves to the content of the response message from the API.
         * @throws in case of irrecoverable errors
         */
        // sendChatGPTRequest: async function (messages) { /** omitted here */ }

        /** Used here but declared in another file: usage description in helptext */
        // helptext: /** omitted here */

    };

    Object.assign(window.hpsChatGPTBookmarklet, hpsChatGPTBookmarklet);
})(window);
