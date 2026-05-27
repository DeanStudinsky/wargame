/**
 * game.js - Core game logic with decoration support
 */

export const WG_COLS = 50;
export const WG_ROWS = 40;
export const WG_TILE_SIZE = 16;

export class GameEngine {
    reset() {
        this.units = [];
        this.winner = null;
        this.bluePoints = 50;
        this.redPoints = 50;
        this.orangePoints = 50;
        this.purplePoints = 50;
        this.turnNumber = 1;
        this.turn = 'blue';
        this.turnOrder = ['blue', 'red', 'orange', 'purple'];
        this.visitedThisEpisode = new Set();
        
        this.generateMap();
        
        this.chests = [
            { id: 1, r: 5, c: WG_COLS - 6, capturedBy: null },
            { id: 2, r: WG_ROWS - 6, c: 5, capturedBy: null },
            { id: 3, r: 5, c: 5, capturedBy: null },
            { id: 4, r: WG_ROWS - 6, c: WG_COLS - 6, capturedBy: null }
        ];
        
        this.chests.forEach(chest => {
            if (this.grid[chest.r]?.[chest.c]?.type === 'water') {
                this.grid[chest.r][chest.c].type = 'plains';
            }
        });

        const positions = [
            {r:4, c:4, o:'blue', t:'city'},
            {r:3, c:4, o:'blue', t:'infantry'},
            {r:4, c:3, o:'blue', t:'archer'},
            {r:WG_ROWS-5, c:WG_COLS-5, o:'red', t:'city'},
            {r:WG_ROWS-4, c:WG_COLS-5, o:'red', t:'infantry'},
            {r:WG_ROWS-5, c:WG_COLS-4, o:'red', t:'archer'},
            {r:4, c:WG_COLS-5, o:'orange', t:'city'},
            {r:3, c:WG_COLS-5, o:'orange', t:'infantry'},
            {r:4, c:WG_COLS-4, o:'orange', t:'archer'},
            {r:WG_ROWS-5, c:4, o:'purple', t:'city'},
            {r:WG_ROWS-4, c:4, o:'purple', t:'infantry'},
            {r:WG_ROWS-5, c:3, o:'purple', t:'archer'}
        ];
        
        let safe = false;
        while (!safe) {
            this.generateMap();
            safe = positions.every(p => this.grid[p.r]?.[p.c]?.type !== 'water');
        }
        
        positions.forEach(p => this.placeUnit(p.r, p.c, p.o, p.t));
        return this.getState();
    }

    generateMap() {
        this.grid = Array(WG_ROWS).fill(0).map(() => 
            Array(WG_COLS).fill(0).map(() => ({ type: 'plains', decorations: [] }))
        );
        
        let lakeSize = Math.floor(Math.random() * 3 + 3);
        let lakeCenterX = Math.floor(WG_COLS / 2);
        let lakeCenterY = Math.floor(WG_ROWS / 2);
        
        for (let r = -lakeSize; r <= lakeSize; r++) {
            for (let c = -lakeSize; c <= lakeSize; c++) {
                if (Math.sqrt(r * r + c * c) < lakeSize && this.grid[lakeCenterY + r]?.[lakeCenterX + c]) {
                    this.grid[lakeCenterY + r][lakeCenterX + c].type = 'water';
                }
            }
        }
        
        const treeTypes = ['tree_round_green', 'tree_round_orange', 'tree_triangle_green', 'tree_tall_green', 'tree_bush_green', 'tree_bush_orange'];
        for (let r = 0; r < WG_ROWS; r++) {
            for (let c = 0; c < WG_COLS; c++) {
                if (this.grid[r][c].type === 'plains' && Math.random() < 0.06) {
                    this.grid[r][c].decorations.push({
                        type: treeTypes[Math.floor(Math.random() * treeTypes.length)]
                    });
                }
            }
        }
    }

    placeUnit(r, c, owner, type) {
        this.units.push({
            id: Math.random(),
            r, c, owner, type,
            health: type === 'city' ? 3 : 1,
            hasMoved: false,
            hasAttacked: false,
            moveRange: type === 'city' ? 0 : 2,
            attackRange: type === 'infantry' ? 1 : 3
        });
    }

    performAction(unitId, action) {
        const unit = this.units.find(u => u.id === unitId);
        if (!unit) return { reward: 0, done: this.winner !== null };

        // Basic validation - just check grid boundaries, detailed validation in AI
        if (action.type === 'move') {
            if (action.toR === undefined || action.toC === undefined) {
                return { reward: -0.05, done: false };
            }
            if (action.toR < 0 || action.toR >= WG_ROWS || action.toC < 0 || action.toC >= WG_COLS) {
                return { reward: -0.05, done: false };
            }
        } else if (action.type === 'attack') {
            if (action.targetR === undefined || action.targetC === undefined) {
                return { reward: -0.05, done: false };
            }
            if (action.targetR < 0 || action.targetR >= WG_ROWS || action.targetC < 0 || action.targetC >= WG_COLS) {
                return { reward: -0.05, done: false };
            }
        }

        let reward = 0;

        if (action.type === 'move' && !unit.hasMoved) {
            const nearestEnemy = this.units.find(u => u.owner !== unit.owner);
            if (nearestEnemy) {
                const distBefore = Math.hypot(unit.c - nearestEnemy.c, unit.r - nearestEnemy.r);
                const distAfter = Math.hypot(action.toC - nearestEnemy.c, action.toR - nearestEnemy.r);
                if (distAfter < distBefore) reward += 0.02;
            }

            unit.r = action.toR;
            unit.c = action.toC;

            const onChest = this.chests.find(c => !c.capturedBy && unit.r === c.r && unit.c === c.c);
            if (onChest) {
                reward += 1.5;
                onChest.capturedBy = unit.owner;
            }
            unit.hasMoved = true;

        } else if (action.type === 'attack' && !unit.hasAttacked) {
            const defender = this.getUnitAt(action.targetR, action.targetC);
            if (defender) {
                defender.health--;
                
                if (defender.type === 'city') {
                    reward += 0.85;
                } else {
                    const base = this.units.find(u => u.owner === unit.owner && u.type === 'city');
                    const dist = base ? Math.hypot(defender.c - base.c, defender.r - base.r) : WG_COLS;
                    let allies = this.units.filter(u => u.owner === unit.owner && Math.hypot(unit.c-u.c, unit.r-u.r) < 3).length;
                    let enemies = this.units.filter(u => u.owner !== unit.owner && Math.hypot(defender.c-u.c, defender.r-u.r) < 3).length;
                    reward += 0.6 + (0.3 / (dist + 1)) + (0.1 * allies) - (0.05 * enemies);
                }

                if (defender.health <= 0) {
                    this.units = this.units.filter(u => u.id !== defender.id);
                    if (defender.type !== 'city') {
                        if (unit.type === 'infantry') {
                            unit.r = action.targetR;
                            unit.c = action.targetC;
                        }
                    }
                }
            }
            unit.hasAttacked = true;
        }
        
        this.checkWinConditions();
        if (this.winner) {
            reward = this.winner === unit.owner ? 2.0 : -2.0;
        }
        return { reward, done: this.winner !== null };
    }

    performPurchase(owner, unitType) {
        const cost = unitType === 'infantry' ? 100 : 150;
        let points;
        if (owner === 'blue') points = this.bluePoints;
        else if (owner === 'red') points = this.redPoints;
        else if (owner === 'orange') points = this.orangePoints;
        else if (owner === 'purple') points = this.purplePoints;
        
        if (points < cost) return { reward: -0.1, done: this.winner !== null };
        
        const city = this.units.find(u => u.owner === owner && u.type === 'city');
        if (!city) return { reward: 0, done: this.winner !== null };
        
        const spawnLoc = this.findSpawnLoc(city);
        if (spawnLoc) {
            if (owner === 'blue') this.bluePoints -= cost;
            else if (owner === 'red') this.redPoints -= cost;
            else if (owner === 'orange') this.orangePoints -= cost;
            else if (owner === 'purple') this.purplePoints -= cost;
            this.placeUnit(spawnLoc.r, spawnLoc.c, owner, unitType);
            return { reward: 0.25, done: this.winner !== null };
        }
        return { reward: -0.05, done: this.winner !== null };
    }

    findSpawnLoc(city) {
        const locs = [{r: city.r - 1, c: city.c}, {r: city.r + 1, c: city.c}, {r: city.r, c: city.c - 1}, {r: city.r, c: city.c + 1}];
        for (const loc of locs) {
            if (loc.r >= 0 && loc.r < WG_ROWS && loc.c >= 0 && loc.c < WG_COLS && !this.getUnitAt(loc.r, loc.c) && this.grid[loc.r][loc.c].type !== 'water') {
                return loc;
            }
        }
        return null;
    }

    endTurn() {
        const currentIndex = this.turnOrder.indexOf(this.turn);
        const nextIndex = (currentIndex + 1) % this.turnOrder.length;
        this.turn = this.turnOrder[nextIndex];
        
        if (this.turn === 'blue') {
            this.turnNumber++;
            if (this.turnNumber % 3 === 0) {
                this.bluePoints += 50;
                this.redPoints += 50;
                this.orangePoints += 50;
                this.purplePoints += 50;
            }
        }
        
        this.units.forEach(u => {
            if (u.owner === this.turn && u.type !== 'city') {
                u.hasMoved = false;
                u.hasAttacked = false;
            }
        });
    }

    getUnitAt(r, c) {
        return this.units.find(u => u.r === r && u.c === c);
    }

    checkWinConditions() {
        const remainingTeams = [...new Set(this.units.filter(u => u.type === 'city').map(u => u.owner))];
        if (remainingTeams.length === 1) {
            this.winner = remainingTeams[0];
        }
    }

    getState() {
        return JSON.parse(JSON.stringify({
            grid: this.grid,
            units: this.units,
            bluePoints: this.bluePoints,
            redPoints: this.redPoints,
            orangePoints: this.orangePoints,
            purplePoints: this.purplePoints,
            turn: this.turn,
            chests: this.chests
        }));
    }

    getPossibleActions(unit) {
        let actions = [{ type: 'none' }];
        if (unit.type === 'city') return actions;

        if (!unit.hasMoved) {
            for (let dr = -unit.moveRange; dr <= unit.moveRange; dr++) {
                for (let dc = -unit.moveRange; dc <= unit.moveRange; dc++) {
                    if (dr === 0 && dc === 0) continue;
                    // Only allow cardinal directions (N, S, E, W) - no diagonals
                    if ((dr !== 0 && dc !== 0) || Math.abs(dr) + Math.abs(dc) > unit.moveRange) continue;

                    const newR = unit.r + dr;
                    const newC = unit.c + dc;

                    if (newR >= 0 && newR < WG_ROWS && newC >= 0 && newC < WG_COLS &&
                        this.grid[newR][newC].type !== 'water' && !this.getUnitAt(newR, newC)) {
                        actions.push({ type: 'move', toR: newR, toC: newC });
                    }
                }
            }
        }

        if (!unit.hasAttacked) {
            for (let dr = -unit.attackRange; dr <= unit.attackRange; dr++) {
                for (let dc = -unit.attackRange; dc <= unit.attackRange; dc++) {
                    if (dr === 0 && dc === 0) continue;
                    // Only allow cardinal directions for attacks
                    if ((dr !== 0 && dc !== 0) || Math.abs(dr) + Math.abs(dc) > unit.attackRange) continue;
                    
                    const targetR = unit.r + dr;
                    const targetC = unit.c + dc;

                    if (targetR >= 0 && targetR < WG_ROWS && targetC >= 0 && targetC < WG_COLS) {
                        const targetUnit = this.getUnitAt(targetR, targetC);
                        if (targetUnit && targetUnit.owner !== unit.owner) {
                            actions.push({ type: 'attack', targetR: targetR, targetC: targetC });
                        }
                    }
                }
            }
        }
        return actions;
    }
}