const mongoose = require('mongoose');

const gameSchema = new mongoose.Schema({
  players: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  moves: [{ type: String }],
  gameState: { type: String, default: 'ongoing' },
  timeControl: { type: Number },
  spectators: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }]
});

module.exports = mongoose.model('Game', gameSchema);