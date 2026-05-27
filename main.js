/**
 * main.js
 */

import { GameEngine, WG_COLS, WG_ROWS, WG_TILE_SIZE } from './game.js';
import { TensorFlowAI } from './ai.js';

const TILE_SHEET_TILE_SIZE = 16;
const TILE_SHEET_MARGIN = 1;
const TS = TILE_SHEET_TILE_SIZE + TILE_SHEET_MARGIN; // 17px step

// Tilesheet grid coords → pixel srcX/srcY
function tsSrc(col, row) {
    return { sx: col * TS, sy: row * TS };
}

// Confirmed sprite coords (tilesheet grid col, row)
const SPRITES = {
    water: [tsSrc(0, 0), tsSrc(1, 0)],                 // animated frames
    tree_round_green:     tsSrc(13, 9),
    tree_round_orange:    tsSrc(14, 9),
    tree_triangle_green:  tsSrc(15, 9),
    tree_tall_green:      tsSrc(15, 10),
    tree_bush_green:      tsSrc(19, 9),
    tree_bush_orange:     tsSrc(20, 9),
    chest_gold:           tsSrc(14, 7),
    campfire:             tsSrc(14, 8),
    // Team banners — single-cell flag variant (col 52)
    // orange-red banner → red team; teal → blue/orange; green → purple
    banner_red:    tsSrc(52, 1),
    banner_teal:   tsSrc(52, 3),
    banner_green:  tsSrc(52, 7),
};

// Map team name → banner sprite
const TEAM_BANNER = {
    blue:   SPRITES.banner_teal,
    red:    SPRITES.banner_red,
    orange: SPRITES.banner_green,
    purple: SPRITES.banner_teal,
};

document.addEventListener('DOMContentLoaded', () => {
    let p5Instance;
    let demoGameEngine = new GameEngine();
    let blueAI = new TensorFlowAI('blue');
    let redAI = new TensorFlowAI('red');
    let orangeAI, purpleAI;
    let episode = 0, totalWins = 0;
    let rewardsHistory = { blue: [], red: [], orange: [], purple: [] };
    let winCounts = { blue: 0, red: 0, orange: 0, purple: 0, draw: 0 };
    let qValuesToDisplay = {};
    let waterFrame = 0;
    let waterAnimInterval = null;

    let tileSheet, grassTile, medievalEnv;
    let imagesLoaded = false;

    // --- State machine ---
    const STATE = { IDLE: 'IDLE', TRAINING: 'TRAINING', PAUSED: 'PAUSED', SHOWCASE: 'SHOWCASE' };
    let appState = STATE.IDLE;
    let trainingActive = false;
    let gamesRemaining = 0;

    const runBtn       = document.getElementById('demo-run-btn');
    const pauseBtn     = document.getElementById('demo-pause-btn');
    const showcaseBtn  = document.getElementById('demo-showcase-btn');
    const resetBtn     = document.getElementById('demo-reset-btn');
    const fullscreenBtn = document.getElementById('fullscreen-btn');
    const saveAIBtn    = document.getElementById('save-ai-btn');
    const loadAIBtn    = document.getElementById('load-ai-btn');
    const loadAIFiles  = document.getElementById('load-ai-files');

    const episodeEl      = document.getElementById('demo-episode');
    const winrateEl      = document.getElementById('demo-winrate');
    const statusEl       = document.getElementById('demo-status');
    const epsilonEl      = document.getElementById('demo-epsilon');
    const turnEl         = document.getElementById('demo-turn');
    const bluePointsEl   = document.getElementById('demo-blue-points');
    const redPointsEl    = document.getElementById('demo-red-points');
    const orangePointsEl = document.getElementById('demo-orange-points');
    const purplePointsEl = document.getElementById('demo-purple-points');

    const rewardOverlay  = document.getElementById('reward-overlay');
    const blueRewardText = document.getElementById('blue-reward-text');
    const redRewardText  = document.getElementById('red-reward-text');
    const ctx = document.getElementById('rewardChart').getContext('2d');

    // --- State transition ---
    function transition(newState) {
        appState = newState;
        switch (newState) {
            case STATE.IDLE:
                runBtn.disabled      = false;
                pauseBtn.disabled    = true;
                showcaseBtn.disabled = false;
                resetBtn.disabled    = false;
                saveAIBtn.disabled   = false;
                loadAIBtn.disabled   = false;
                runBtn.textContent   = 'Run Training (100 Games)';
                pauseBtn.textContent = 'Pause Training';
                break;
            case STATE.TRAINING:
                runBtn.disabled      = true;
                pauseBtn.disabled    = false;
                showcaseBtn.disabled = true;
                resetBtn.disabled    = true;
                saveAIBtn.disabled   = true;
                loadAIBtn.disabled   = true;
                pauseBtn.textContent = 'Pause Training';
                break;
            case STATE.PAUSED:
                runBtn.disabled      = false;
                pauseBtn.disabled    = true;
                showcaseBtn.disabled = false;
                resetBtn.disabled    = false;
                saveAIBtn.disabled   = false;
                loadAIBtn.disabled   = false;
                runBtn.textContent   = `Resume (${gamesRemaining} left)`;
                statusEl.textContent = `Paused — ${gamesRemaining} games remaining`;
                break;
            case STATE.SHOWCASE:
                runBtn.disabled      = true;
                pauseBtn.disabled    = true;
                showcaseBtn.disabled = true;
                resetBtn.disabled    = false;
                saveAIBtn.disabled   = true;
                loadAIBtn.disabled   = true;
                break;
        }
    }

    // --- Scripted AIs ---
    class OrangeDefensiveAI {
        constructor(owner) { this.owner = owner; }
        async chooseAction(engine) {
            let totalReward = 0;
            const state   = engine.getState();
            const myUnits = state.units.filter(u => u.owner === this.owner && u.type !== 'city');
            const myCity  = state.units.find(u => u.owner === this.owner && u.type === 'city');
            if (!myCity) return 0;
            if (Math.random() < 0.2) engine.performPurchase(this.owner, 'infantry');
            for (const unit of myUnits) {
                const validActions  = engine.getPossibleActions(unit);
                const distToCity    = Math.hypot(unit.c - myCity.c, unit.r - myCity.r);
                const nearbyEnemies = state.units.filter(u =>
                    u.owner !== this.owner &&
                    Math.hypot(unit.c - u.c, unit.r - u.r) <= unit.attackRange
                );
                if (nearbyEnemies.length > 0) {
                    const attackActions = validActions.filter(a => a.type === 'attack');
                    if (attackActions.length > 0) {
                        const { reward } = engine.performAction(unit.id, attackActions[0]);
                        totalReward += reward;
                        continue;
                    }
                }
                if (distToCity > 5) {
                    const moveActions = validActions.filter(a => a.type === 'move');
                    let bestMove = moveActions[0] || validActions[0], bestDist = Infinity;
                    for (const action of moveActions) {
                        const dist = Math.hypot(action.toC - myCity.c, action.toR - myCity.r);
                        if (dist < bestDist && dist <= 5) { bestDist = dist; bestMove = action; }
                    }
                    const { reward } = engine.performAction(unit.id, bestMove);
                    totalReward += reward;
                } else {
                    const { reward } = engine.performAction(unit.id, { type: 'none' });
                    totalReward += reward;
                }
            }
            return totalReward;
        }
    }

    class PurpleAggressiveAI {
        constructor(owner) { this.owner = owner; }
        async chooseAction(engine) {
            let totalReward = 0;
            const state   = engine.getState();
            const myUnits = state.units.filter(u => u.owner === this.owner && u.type !== 'city');
            if (Math.random() < 0.3) engine.performPurchase(this.owner, Math.random() < 0.6 ? 'infantry' : 'archer');
            for (const unit of myUnits) {
                const validActions  = engine.getPossibleActions(unit);
                const attackActions = validActions.filter(a => a.type === 'attack');
                if (attackActions.length > 0) {
                    const action = attackActions[Math.floor(Math.random() * attackActions.length)];
                    const { reward } = engine.performAction(unit.id, action);
                    totalReward += reward;
                } else {
                    const enemyUnits = state.units.filter(u => u.owner !== this.owner);
                    if (enemyUnits.length > 0) {
                        let closestEnemy = enemyUnits[0], minDist = Infinity;
                        for (const enemy of enemyUnits) {
                            const dist = Math.hypot(unit.c - enemy.c, unit.r - enemy.r);
                            if (dist < minDist) { minDist = dist; closestEnemy = enemy; }
                        }
                        const moveActions = validActions.filter(a => a.type === 'move');
                        let bestMove = moveActions[0] || validActions[0], bestDist = Infinity;
                        for (const action of moveActions) {
                            const dist = Math.hypot(action.toC - closestEnemy.c, action.toR - closestEnemy.r);
                            if (dist < bestDist) { bestDist = dist; bestMove = action; }
                        }
                        const { reward } = engine.performAction(unit.id, bestMove);
                        totalReward += reward;
                    }
                }
            }
            return totalReward;
        }
    }

    orangeAI = new OrangeDefensiveAI('orange');
    purpleAI = new PurpleAggressiveAI('purple');

    // --- Chart ---
    const rewardChart = new Chart(ctx, {
        type: 'line',
        data: {
            labels: [],
            datasets: [
                { label: 'Blue',   data: [], borderColor: '#63b3ed', backgroundColor: 'rgba(99,179,237,0.1)',  tension: 0.1, pointRadius: 2 },
                { label: 'Red',    data: [], borderColor: '#f56565', backgroundColor: 'rgba(245,101,101,0.1)', tension: 0.1, pointRadius: 2 },
                { label: 'Orange', data: [], borderColor: '#f6ad55', backgroundColor: 'rgba(246,173,85,0.1)',  tension: 0.1, pointRadius: 2 },
                { label: 'Purple', data: [], borderColor: '#b794f4', backgroundColor: 'rgba(183,148,244,0.1)', tension: 0.1, pointRadius: 2 }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: { y: { beginAtZero: false } },
            plugins: { legend: { labels: { boxWidth: 12, font: { size: 11 } } } }
        }
    });

    // --- Image loading ---
    function loadImages(p) {
        let loadCount = 0;
        const onLoad = () => {
            loadCount++;
            if (loadCount === 3) {
                imagesLoaded = true;
                if (p5Instance) p5Instance.redraw();
            }
        };
        tileSheet   = p.loadImage('visual-assets/tilesheet_masked.png',     onLoad, () => console.error('tilesheet_masked missing'));
        grassTile   = p.loadImage('visual-assets/GrassTile.png',            onLoad, () => console.error('GrassTile missing'));
        medievalEnv = p.loadImage('visual-assets/medievalEnvironment.png',  onLoad, () => console.error('medievalEnvironment missing'));
    }

    function getTeamColor(owner) {
        return { blue: '#63b3ed', red: '#f56565', orange: '#f6ad55', purple: '#b794f4' }[owner] || '#ffffff';
    }

    // Draw a sprite from tileSheet at canvas position (dx, dy)
    function drawSprite(p, sprite, dx, dy, size) {
        p.image(tileSheet, dx, dy, size, size, sprite.sx, sprite.sy, TILE_SHEET_TILE_SIZE, TILE_SHEET_TILE_SIZE);
    }

    // --- p5 sketch ---
    function sketch(p) {
        p.setup = function() {
            p.createCanvas(WG_COLS * WG_TILE_SIZE, WG_ROWS * WG_TILE_SIZE).parent('wargame-canvas-container');
            p.noLoop();
            loadImages(p);
        };

        p.draw = function() {
            p.background(50);
            if (!demoGameEngine || !demoGameEngine.grid) return;

            const useImages = imagesLoaded && tileSheet && grassTile;
            const currentWaterSprite = SPRITES.water[waterFrame % 2];

            // --- Terrain pass ---
            for (let r = 0; r < WG_ROWS; r++) {
                for (let c = 0; c < WG_COLS; c++) {
                    const tile = demoGameEngine.grid[r]?.[c];
                    if (!tile) continue;
                    const dx = c * WG_TILE_SIZE;
                    const dy = r * WG_TILE_SIZE;

                    if (tile.type === 'water') {
                        if (useImages) {
                            drawSprite(p, currentWaterSprite, dx, dy, WG_TILE_SIZE);
                        } else {
                            p.fill('#4299E1'); p.stroke(0);
                            p.rect(dx, dy, WG_TILE_SIZE, WG_TILE_SIZE);
                        }
                    } else {
                        if (useImages) {
                            p.image(grassTile, dx, dy, WG_TILE_SIZE, WG_TILE_SIZE);
                        } else {
                            p.fill('#68D391'); p.stroke(0);
                            p.rect(dx, dy, WG_TILE_SIZE, WG_TILE_SIZE);
                        }
                    }
                }
            }

            // --- Decoration pass (trees) ---
            for (let r = 0; r < WG_ROWS; r++) {
                for (let c = 0; c < WG_COLS; c++) {
                    const tile = demoGameEngine.grid[r]?.[c];
                    if (!tile || tile.type === 'water' || !tile.decorations?.length) continue;
                    const dx = c * WG_TILE_SIZE;
                    const dy = r * WG_TILE_SIZE;
                    const decType = tile.decorations[0].type;

                    if (useImages && SPRITES[decType]) {
                        drawSprite(p, SPRITES[decType], dx, dy, WG_TILE_SIZE);
                    } else if (useImages && medievalEnv) {
                        // Fallback for any unrecognised decoration type
                        p.blendMode(p.MULTIPLY);
                        p.image(medievalEnv, dx, dy, WG_TILE_SIZE, WG_TILE_SIZE);
                        p.blendMode(p.BLEND);
                    }
                }
            }

            // --- Chest pass ---
            demoGameEngine.chests.forEach(chest => {
                if (!chest.capturedBy) {
                    const dx = chest.c * WG_TILE_SIZE;
                    const dy = chest.r * WG_TILE_SIZE;
                    if (useImages) {
                        drawSprite(p, SPRITES.chest_gold, dx, dy, WG_TILE_SIZE);
                    } else {
                        p.fill('#FFD700'); p.stroke(0); p.strokeWeight(1);
                        p.textAlign(p.CENTER, p.CENTER); p.textSize(12);
                        p.text('💰', dx + WG_TILE_SIZE / 2, dy + WG_TILE_SIZE / 2);
                    }
                }
            });

            // --- Unit pass ---
            demoGameEngine.units.forEach(unit => {
                const x  = unit.c * WG_TILE_SIZE + WG_TILE_SIZE / 2;
                const y  = unit.r * WG_TILE_SIZE + WG_TILE_SIZE / 2;
                const dx = unit.c * WG_TILE_SIZE;
                const dy = unit.r * WG_TILE_SIZE;

                p.fill(getTeamColor(unit.owner)); p.stroke(255); p.strokeWeight(1.5);

                if (unit.type === 'city') {
                    if (useImages) {
                        // Campfire base
                        drawSprite(p, SPRITES.campfire, dx, dy, WG_TILE_SIZE);
                        // Team banner overlaid at half-size in top-right corner
                        const banner = TEAM_BANNER[unit.owner];
                        if (banner) {
                            const half = WG_TILE_SIZE / 2;
                            p.image(
                                tileSheet,
                                dx + half, dy,
                                half, half,
                                banner.sx, banner.sy,
                                TILE_SHEET_TILE_SIZE, TILE_SHEET_TILE_SIZE
                            );
                        }
                        // Health number
                        p.noStroke(); p.fill(255); p.textSize(8); p.textAlign(p.CENTER, p.CENTER);
                        p.text(unit.health, x, y + 4);
                    } else {
                        p.rectMode(p.CENTER); p.rect(x, y, WG_TILE_SIZE * 0.8, WG_TILE_SIZE * 0.8); p.rectMode(p.CORNER);
                        p.fill(0); p.textSize(10); p.textAlign(p.CENTER, p.CENTER);
                        p.text(unit.health, x, y);
                    }
                } else if (unit.type === 'infantry') {
                    p.ellipse(x, y, WG_TILE_SIZE * 0.7);
                } else if (unit.type === 'archer') {
                    p.triangle(
                        x,                     y - WG_TILE_SIZE * 0.3,
                        x - WG_TILE_SIZE * 0.3, y + WG_TILE_SIZE * 0.3,
                        x + WG_TILE_SIZE * 0.3, y + WG_TILE_SIZE * 0.3
                    );
                }
            });

            // --- Q-value overlay ---
            for (const posKey in qValuesToDisplay) {
                const [r, c] = posKey.split(',').map(Number);
                p.fill(255, 255, 0, 150); p.noStroke();
                p.textAlign(p.CENTER, p.CENTER); p.textSize(10);
                p.text(qValuesToDisplay[posKey].toFixed(2), c * WG_TILE_SIZE + WG_TILE_SIZE / 2, r * WG_TILE_SIZE + WG_TILE_SIZE / 2);
            }
        };
    }

    // --- UI helpers ---
    function updateChart() {
        const teams = ['blue', 'red', 'orange', 'purple'];
        const maxLen = Math.max(...teams.map(t => rewardsHistory[t].length));
        const labels = [];
        for (let i = 0; i < maxLen; i += 10) labels.push(`${i + 10}`);

        rewardChart.data.labels = labels;
        teams.forEach((team, idx) => {
            const hist = rewardsHistory[team];
            const avgs = [];
            for (let i = 0; i < hist.length; i += 10) {
                const chunk = hist.slice(i, i + 10);
                avgs.push(chunk.reduce((a, b) => a + b, 0) / chunk.length);
            }
            rewardChart.data.datasets[idx].data = avgs;
        });
        rewardChart.update();
    }

    function updateUI() {
        episodeEl.textContent      = episode;
        epsilonEl.textContent      = blueAI.epsilon.toFixed(2);
        winrateEl.textContent      = episode > 0 ? `${((winCounts.blue / episode) * 100).toFixed(1)}%` : '0%';
        turnEl.textContent         = demoGameEngine.turnNumber;
        bluePointsEl.textContent   = demoGameEngine.bluePoints;
        redPointsEl.textContent    = demoGameEngine.redPoints;
        orangePointsEl.textContent = demoGameEngine.orangePoints;
        purplePointsEl.textContent = demoGameEngine.purplePoints;
        updateChart();
    }

    function stopWaterAnim() {
        if (waterAnimInterval) { clearInterval(waterAnimInterval); waterAnimInterval = null; }
    }

    // --- Game runner ---
    async function runSingleGame(showcase = false) {
        demoGameEngine.reset();
        let done = false;
        let totalBlueReward = 0, totalRedReward = 0, totalOrangeReward = 0, totalPurpleReward = 0;
        let turnCount = 0;

        if (showcase) {
            p5Instance.loop();
            rewardOverlay.style.display = 'block';
            waterAnimInterval = setInterval(() => {
                waterFrame = (waterFrame + 1) % 2;
                p5Instance.redraw();
            }, 500);
        }

        while (!done && turnCount < 400) {
            if (!showcase && !trainingActive) break;

            let aiToMove;
            if (demoGameEngine.turn === 'blue')        aiToMove = blueAI;
            else if (demoGameEngine.turn === 'red')    aiToMove = redAI;
            else if (demoGameEngine.turn === 'orange') aiToMove = orangeAI;
            else if (demoGameEngine.turn === 'purple') aiToMove = purpleAI;

            if (showcase && demoGameEngine.turn === 'blue') {
                qValuesToDisplay = blueAI.getQValuesForShowcase(demoGameEngine);
                p5Instance.redraw();
                await new Promise(r => setTimeout(r, 400));
            }

            const turnReward = await aiToMove.chooseAction(demoGameEngine);
            qValuesToDisplay = {};
            if (demoGameEngine.turn === 'blue')        totalBlueReward   += turnReward;
            else if (demoGameEngine.turn === 'red')    totalRedReward    += turnReward;
            else if (demoGameEngine.turn === 'orange') totalOrangeReward += turnReward;
            else if (demoGameEngine.turn === 'purple') totalPurpleReward += turnReward;
            blueRewardText.textContent = `Blue: ${totalBlueReward.toFixed(2)}`;
            redRewardText.textContent  = `Red: ${totalRedReward.toFixed(2)}`;

            demoGameEngine.endTurn();
            done = demoGameEngine.winner !== null;
            turnCount++;

            if (showcase) {
                updateUI(); p5Instance.redraw();
                await new Promise(r => setTimeout(r, 150));
            } else {
                await new Promise(r => setTimeout(r, 0));
            }
        }

        if (showcase) {
            p5Instance.noLoop();
            rewardOverlay.style.display = 'none';
            stopWaterAnim();
        }

        return { winner: demoGameEngine.winner, blue: totalBlueReward, red: totalRedReward, orange: totalOrangeReward, purple: totalPurpleReward };
    }

    // --- Training loop ---
    async function startTraining() {
        transition(STATE.TRAINING);
        trainingActive = true;

        while (gamesRemaining > 0 && trainingActive) {
            episode++;
            gamesRemaining--;
            statusEl.textContent = `Training... game ${episode} (${gamesRemaining} left)`;

            const result = await runSingleGame(false);

            if (!trainingActive) { transition(STATE.PAUSED); return; }

            if (result.winner && winCounts[result.winner] !== undefined) winCounts[result.winner]++;
            else if (!result.winner) winCounts.draw++;
            if (result.winner === 'blue') totalWins++;

            rewardsHistory.blue.push(result.blue);
            rewardsHistory.red.push(result.red);
            rewardsHistory.orange.push(result.orange);
            rewardsHistory.purple.push(result.purple);

            if (episode > 10 && episode % 5 === 0) {
                statusEl.textContent = `Training models... (game ${episode})`;
                await blueAI.train();
                await redAI.train();
            }
            if (episode % 20 === 0) {
                blueAI.updateTargetModel();
                redAI.updateTargetModel();
            }

            updateUI();
            await new Promise(r => setTimeout(r, 0));
        }

        if (trainingActive) {
            statusEl.textContent = 'Training complete. Ready.';
            gamesRemaining = 0;
            transition(STATE.IDLE);
        }
    }

    // --- Button handlers ---
    runBtn.addEventListener('click', () => {
        if (appState === STATE.IDLE) gamesRemaining = 100;
        startTraining();
    });

    pauseBtn.addEventListener('click', () => {
        if (appState !== STATE.TRAINING) return;
        trainingActive = false;
    });

    showcaseBtn.addEventListener('click', async () => {
        if (appState !== STATE.IDLE && appState !== STATE.PAUSED) return;
        const returnState = appState;
        transition(STATE.SHOWCASE);
        statusEl.textContent = 'Running showcase game...';
        await runSingleGame(true);
        statusEl.textContent = `Showcase done. Winner: ${demoGameEngine.winner || 'Draw'}.`;
        transition(returnState === STATE.PAUSED && gamesRemaining > 0 ? STATE.PAUSED : STATE.IDLE);
    });

    resetBtn.addEventListener('click', () => {
        trainingActive = false;
        stopWaterAnim();
        p5Instance.noLoop();
        rewardOverlay.style.display = 'none';

        blueAI   = new TensorFlowAI('blue');
        redAI    = new TensorFlowAI('red');
        orangeAI = new OrangeDefensiveAI('orange');
        purpleAI = new PurpleAggressiveAI('purple');

        episode = 0; totalWins = 0;
        rewardsHistory = { blue: [], red: [], orange: [], purple: [] };
        gamesRemaining = 0;
        winCounts = { blue: 0, red: 0, orange: 0, purple: 0, draw: 0 };
        qValuesToDisplay = {};

        demoGameEngine.reset();
        updateUI(); p5Instance.redraw();
        statusEl.textContent = 'AI reset. Ready.';
        transition(STATE.IDLE);
    });

    fullscreenBtn.addEventListener('click', () => {
        const demoSection = document.getElementById('demo');
        if (!document.fullscreenElement) {
            demoSection.requestFullscreen?.().catch(() => { statusEl.textContent = 'Fullscreen blocked by browser.'; });
        } else {
            document.exitFullscreen?.();
        }
    });

    saveAIBtn.addEventListener('click', async () => {
        await blueAI.model.save('downloads://wargame-ai-student');
        statusEl.textContent = 'Blue AI saved.';
    });

    loadAIBtn.addEventListener('click', () => loadAIFiles.click());

    loadAIFiles.addEventListener('change', async (event) => {
        if (event.target.files.length !== 2) { statusEl.textContent = 'Error: select both .json and .bin files.'; return; }
        const jsonFile    = Array.from(event.target.files).find(f => f.name.endsWith('.json'));
        const weightsFile = Array.from(event.target.files).find(f => f.name.endsWith('.bin'));
        if (!jsonFile || !weightsFile) { statusEl.textContent = 'Error: missing .json or .bin file.'; return; }
        try {
            const loadedModel = await tf.loadLayersModel(tf.io.browserFiles([jsonFile, weightsFile]));
            blueAI.model = loadedModel;
            blueAI.updateTargetModel();
            statusEl.textContent = 'Blue AI loaded.';
        } catch (e) {
            statusEl.textContent = `Load error: ${e.message}`;
        }
    });

    // --- Init ---
    p5Instance = new p5(sketch);
    transition(STATE.IDLE);
    updateUI();
});
