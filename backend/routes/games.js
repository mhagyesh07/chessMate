const express = require('express');
const authMiddleware = require('../middleware/auth');
const Game = require('../models/Game');

const router = express.Router();

// Get game history
router.get('/history', authMiddleware, async (req, res) => {
  try {
    const games = await Game.find({
      $or: [
        { 'players.white': req.user.userId },
        { 'players.black': req.user.userId }
      ]
    }).populate('players.white players.black', 'username');

    res.json(games);
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
