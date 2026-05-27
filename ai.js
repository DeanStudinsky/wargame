/**
 * ai.js
 */

import { WG_ROWS, WG_COLS } from './game.js';

class ReplayBuffer {
    constructor(capacity) {
        this.capacity = capacity;
        this.buffer = [];
        this.position = 0;
    }

    add(experience) {
        if (this.buffer.length < this.capacity) {
            this.buffer.push(null);
        }
        this.buffer[this.position] = experience;
        this.position = (this.position + 1) % this.capacity;
    }

    // Prioritize recent experiences: 70% from last 20% of buffer, 30% uniform
    sample(batchSize) {
        const validSamples = this.buffer.filter(b => b !== null);
        if (validSamples.length === 0) return [];

        const recentCutoff = Math.floor(validSamples.length * 0.8);
        const recent = validSamples.slice(recentCutoff);
        const older = validSamples.slice(0, recentCutoff);

        const samples = new Set();
        const targetRecent = Math.floor(batchSize * 0.7);

        while (samples.size < targetRecent && recent.length > 0) {
            samples.add(recent[Math.floor(Math.random() * recent.length)]);
        }
        while (samples.size < batchSize && validSamples.length > 0) {
            const pool = older.length > 0 ? older : recent;
            samples.add(pool[Math.floor(Math.random() * pool.length)]);
        }
        return Array.from(samples);
    }

    size() {
        return this.buffer.filter(b => b !== null).length;
    }
}

export class TensorFlowAI {
    constructor(owner, lr = 5e-4, gamma = 0.95) {
        this.owner = owner;
        this.gamma = gamma;
        this.learningRate = lr;
        this.epsilon = 1.0;
        this.epsilonDecay = 0.9995;
        this.epsilonMin = 0.05;
        this.actionMap = {
            'moveN': 0, 'moveS': 1, 'moveE': 2, 'moveW': 3,
            'attackN': 4, 'attackS': 5, 'attackE': 6, 'attackW': 7,
            'none': 8
        };
        this.purchaseActionSpace = 3;
        this.model = this.createModel();
        this.targetModel = this.createModel();
        this.updateTargetModel();
        this.replayBuffer = new ReplayBuffer(10000);
    }

    createModel() {
        // Channel layout: 0=ally type, 1=enemy type, 2=water, 3=chest, 4=ally health, 5=enemy health
        const input = tf.layers.input({ shape: [WG_ROWS, WG_COLS, 6] });
        const conv1 = tf.layers.conv2d({ filters: 32, kernelSize: 3, activation: 'relu', padding: 'same' }).apply(input);
        const conv2 = tf.layers.conv2d({ filters: 64, kernelSize: 3, activation: 'relu', padding: 'same' }).apply(conv1);
        const flat = tf.layers.flatten().apply(conv2);
        const dense1 = tf.layers.dense({ units: 256, activation: 'relu' }).apply(flat);
        const dense2 = tf.layers.dense({ units: 128, activation: 'relu' }).apply(dense1);
        const actionHead = tf.layers.dense({
            units: Object.keys(this.actionMap).length,
            activation: 'linear',
            name: 'action'
        }).apply(dense2);
        const purchaseHead = tf.layers.dense({
            units: this.purchaseActionSpace,
            activation: 'linear',
            name: 'purchase'
        }).apply(dense2);
        const model = tf.model({ inputs: input, outputs: [actionHead, purchaseHead] });
        model.compile({
            optimizer: tf.train.adam(this.learningRate),
            loss: 'meanSquaredError'
        });
        return model;
    }

    updateTargetModel() {
        this.targetModel.setWeights(this.model.getWeights());
    }

    getStateTensor(state) {
        return tf.tidy(() => {
            // 6-channel encoding: ally type, enemy type, water, chest, ally health, enemy health
            const buffer = tf.buffer([WG_ROWS, WG_COLS, 6]);

            for (let r = 0; r < WG_ROWS; r++) {
                for (let c = 0; c < WG_COLS; c++) {
                    if (state.grid[r][c].type === 'water') {
                        buffer.set(1, r, c, 2);
                    }
                }
            }

            state.chests.forEach(chest => {
                if (!chest.capturedBy) {
                    buffer.set(1, chest.r, chest.c, 3);
                }
            });

            for (const unit of state.units) {
                const typeVal = unit.type === 'infantry' ? 1 : (unit.type === 'archer' ? 2 : 3);
                const maxHp = unit.type === 'city' ? 3 : 1;
                const healthVal = unit.health / maxHp;

                if (unit.owner === this.owner) {
                    // Channels 0 (ally type) and 4 (ally health)
                    buffer.set(typeVal, unit.r, unit.c, 0);
                    buffer.set(healthVal, unit.r, unit.c, 4);
                } else {
                    // Channels 1 (enemy type) and 5 (enemy health)
                    buffer.set(typeVal, unit.r, unit.c, 1);
                    buffer.set(healthVal, unit.r, unit.c, 5);
                }
            }

            return buffer.toTensor().expandDims(0);
        });
    }

    _getActionKey(unit, action) {
        if (action.type === 'none') return 'none';
        let dR, dC;
        const actionPrefix = action.type;
        if (action.type === 'move') {
            dR = action.toR - unit.r;
            dC = action.toC - unit.c;
        } else {
            dR = action.targetR - unit.r;
            dC = action.targetC - unit.c;
        }
        if (dR === 0 && dC === 0) return 'none';
        if (Math.abs(dR) > Math.abs(dC)) {
            return dR > 0 ? `${actionPrefix}S` : `${actionPrefix}N`;
        } else {
            return dC > 0 ? `${actionPrefix}E` : `${actionPrefix}W`;
        }
    }

    async chooseAction(engine) {
        let totalReward = 0;
        const state = engine.getState();
        const myUnits = state.units.filter(u => u.owner === this.owner && u.type !== 'city');
        let stateTensor;
        try {
            stateTensor = this.getStateTensor(state);

            if (Math.random() < this.epsilon) {
                // Random purchase
                const randPurchase = Math.floor(Math.random() * this.purchaseActionSpace);
                if (randPurchase === 0) engine.performPurchase(this.owner, 'infantry');
                else if (randPurchase === 1) engine.performPurchase(this.owner, 'archer');

                for (const unit of myUnits) {
                    const validActions = engine.getPossibleActions(unit);
                    if (validActions.length > 0) {
                        const action = validActions[Math.floor(Math.random() * validActions.length)];
                        const { reward, done } = engine.performAction(unit.id, action);
                        totalReward += reward;
                        const nextState = engine.getState();
                        this.replayBuffer.add([state, unit.id, action, reward, nextState, done, randPurchase]);
                    }
                }
            } else {
                const predictions = this.model.predict(stateTensor);
                const actionQValues = predictions[0];
                const purchaseQValues = predictions[1];
                const bestPurchaseAction = purchaseQValues.argMax(1).dataSync()[0];

                if (bestPurchaseAction === 0) engine.performPurchase(this.owner, 'infantry');
                else if (bestPurchaseAction === 1) engine.performPurchase(this.owner, 'archer');

                const qArray = actionQValues.arraySync()[0];
                tf.dispose([actionQValues, purchaseQValues]);

                for (const unit of myUnits) {
                    const validActions = engine.getPossibleActions(unit);
                    if (validActions.length > 0) {
                        let bestAction = validActions[0], maxQ = -Infinity;
                        for (const action of validActions) {
                            const actionKey = this._getActionKey(unit, action);
                            const q = qArray[this.actionMap[actionKey]];
                            if (q > maxQ) {
                                maxQ = q;
                                bestAction = action;
                            }
                        }
                        const { reward, done } = engine.performAction(unit.id, bestAction);
                        totalReward += reward;
                        const nextState = engine.getState();
                        this.replayBuffer.add([state, unit.id, bestAction, reward, nextState, done, bestPurchaseAction]);
                    }
                }
            }
        } finally {
            if (stateTensor) stateTensor.dispose();
        }
        this.epsilon = Math.max(this.epsilonMin, this.epsilon * this.epsilonDecay);
        return totalReward;
    }

    getQValuesForShowcase(engine) {
        const state = engine.getState();
        const stateTensor = this.getStateTensor(state);
        const predictions = this.model.predict(stateTensor);
        const actionQValues = predictions[0];
        const qArray = actionQValues.arraySync()[0];
        tf.dispose([stateTensor, actionQValues, predictions[1]]);

        const qValueMap = {};
        const myUnits = state.units.filter(u => u.owner === this.owner && u.type !== 'city');
        for (const unit of myUnits) {
            const validActions = engine.getPossibleActions(unit);
            for (const action of validActions) {
                if (action.type === 'move') {
                    const key = `${action.toR},${action.toC}`;
                    const actionKey = this._getActionKey(unit, action);
                    qValueMap[key] = qArray[this.actionMap[actionKey]];
                }
            }
        }
        return qValueMap;
    }

    async train(batchSize = 32) {
        if (this.replayBuffer.size() < batchSize) return;
        const batch = this.replayBuffer.sample(batchSize);
        if (batch.length === 0) return;

        let states, nextStates, nextActionQ, nextPurchaseQ;
        try {
            states = tf.concat(batch.map(b => this.getStateTensor(b[0])));
            nextStates = tf.concat(batch.map(b => this.getStateTensor(b[4])));

            const currentPredictions = this.model.predict(states);
            const currentActionQ = currentPredictions[0];
            const currentPurchaseQ = currentPredictions[1];

            const nextPredictions = this.targetModel.predict(nextStates);
            nextActionQ = nextPredictions[0];
            nextPurchaseQ = nextPredictions[1];

            const actionQArray = currentActionQ.arraySync();
            const purchaseQArray = currentPurchaseQ.arraySync();
            const nextActionMaxQs = nextActionQ.max(1).dataSync();
            const nextPurchaseMaxQs = nextPurchaseQ.max(1).dataSync();

            batch.forEach((memory, index) => {
                const [state, unitId, action, reward, , done, purchaseChoice] = memory;

                // --- Action head target ---
                let actionTarget = reward;
                if (!done) {
                    const nq = nextActionMaxQs[index];
                    actionTarget = reward + this.gamma * (isFinite(nq) ? nq : 0);
                }
                const unit = state.units.find(u => u.id === unitId);
                const actionKey = (!unit || action.type === 'none')
                    ? 'none'
                    : this._getActionKey(unit, action);
                const actionIndex = this.actionMap[actionKey];
                if (actionIndex !== undefined && isFinite(actionTarget)) {
                    actionQArray[index][actionIndex] = actionTarget;
                }

                // --- Purchase head target ---
                // Reward for purchase is embedded in the action reward; propagate same signal
                let purchaseTarget = reward;
                if (!done) {
                    const npq = nextPurchaseMaxQs[index];
                    purchaseTarget = reward + this.gamma * (isFinite(npq) ? npq : 0);
                }
                if (purchaseChoice !== undefined && isFinite(purchaseTarget)) {
                    purchaseQArray[index][purchaseChoice] = purchaseTarget;
                }
            });

            const actionTargetTensor = tf.tensor2d(actionQArray);
            const purchaseTargetTensor = tf.tensor2d(purchaseQArray);

            await this.model.fit(states, [actionTargetTensor, purchaseTargetTensor], {
                epochs: 1,
                verbose: 0
            });

            tf.dispose([
                currentActionQ, currentPurchaseQ,
                nextActionQ, nextPurchaseQ,
                actionTargetTensor, purchaseTargetTensor
            ]);
        } finally {
            if (states) states.dispose();
            if (nextStates) nextStates.dispose();
        }
    }
}
