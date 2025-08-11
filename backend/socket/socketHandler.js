const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Game = require('../models/Game');
const Chess = require('chess.js').Chess;

// Store active games
const activeGames = new Map();

// Socket authentication middleware
const authenticateSocket = async (socket, next) => {
  try {
    const token = socket.handshake.auth.token;
    if (!token) {
      return next(new Error('Authentication error'));
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(decoded.userId).select('-password');
    
    if (!user) {
      return next(new Error('Authentication error'));
    }

    socket.userId = user._id.toString();
    socket.username = user.username;
    next();
  } catch (error) {
    next(new Error('Authentication error'));
  }
};

module.exports = (io) => {
  io.use(authenticateSocket);

  io.on('connection', (socket) => {
    console.log(`User connected: ${socket.username} (${socket.userId})`);

    // Join game queue or spectate
    socket.on('joinQueue', async () => {
      try {
        // Find or create a waiting game
        let game = await findWaitingGame();
        
        if (!game) {
          // Create new game with this user as white
          game = await createNewGame(socket.userId);
          activeGames.set(game._id.toString(), {
            chess: new Chess(),
            players: { white: socket.userId, black: null },
            spectators: new Set(),
            timers: {
              whiteTime: 600000, // 10 minutes
              blackTime: 600000,
              lastMoveTime: Date.now()
            }
          });
          
          socket.join(game._id.toString());
          socket.gameId = game._id.toString();
          socket.emit('gameJoined', {
            gameId: game._id,
            color: 'white',
            gameState: game.gameState,
            waitingForOpponent: true
          });
        } else {
          // Join existing game as black
          game.players.black = socket.userId;
          await game.save();
          
          const gameData = activeGames.get(game._id.toString());
          gameData.players.black = socket.userId;
          
          socket.join(game._id.toString());
          socket.gameId = game._id.toString();
          
          // Notify both players game is starting
          io.to(game._id.toString()).emit('gameStarted', {
            gameId: game._id,
            players: {
              white: { id: game.players.white },
              black: { id: socket.userId }
            },
            gameState: game.gameState
          });
        }
      } catch (error) {
        socket.emit('error', { message: 'Failed to join game' });
      }
    });

    // Handle chess moves
    socket.on('makeMove', async (moveData) => {
      try {
        const gameId = socket.gameId;
        if (!gameId) return;

        const game = await Game.findById(gameId);
        const gameData = activeGames.get(gameId);
        
        if (!game || !gameData) {
          socket.emit('error', { message: 'Game not found' });
          return;
        }

        // Validate it's the player's turn
        const isWhite = game.players.white.toString() === socket.userId;
        const isBlack = game.players.black.toString() === socket.userId;
        
        if (!isWhite && !isBlack) {
          socket.emit('error', { message: 'You are not a player in this game' });
          return;
        }

        const currentTurn = gameData.chess.turn();
        if ((currentTurn === 'w' && !isWhite) || (currentTurn === 'b' && !isBlack)) {
          socket.emit('error', { message: 'Not your turn' });
          return;
        }

        // Attempt the move
        const move = gameData.chess.move({
          from: moveData.from,
          to: moveData.to,
          promotion: moveData.promotion || 'q'
        });

        if (!move) {
          socket.emit('error', { message: 'Invalid move' });
          return;
        }

        // Save move to database
        game.moves.push({
          from: moveData.from,
          to: moveData.to,
          piece: move.piece,
          moveNumber: Math.ceil(game.moves.length / 2) + 1,
          timestamp: new Date()
        });

        // Update game state
        game.gameState.fen = gameData.chess.fen();
        game.gameState.turn = gameData.chess.turn();

        // Check for game over
        if (gameData.chess.isGameOver()) {
          game.gameState.isGameOver = true;
          
          if (gameData.chess.isCheckmate()) {
            game.gameState.winner = gameData.chess.turn() === 'w' ? 'black' : 'white';
            game.gameState.endReason = 'checkmate';
          } else if (gameData.chess.isDraw()) {
            game.gameState.winner = 'draw';
            game.gameState.endReason = 'draw';
          }
          
          game.endedAt = new Date();
          await updatePlayerStats(game);
        }

        await game.save();

        // Broadcast move to all players and spectators
        io.to(gameId).emit('moveMade', {
          move: moveData,
          gameState: game.gameState,
          moveHistory: game.moves.slice(-10) // Last 10 moves
        });

        // If game is over, notify clients
        if (game.gameState.isGameOver) {
          io.to(gameId).emit('gameOver', {
            winner: game.gameState.winner,
            reason: game.gameState.endReason
          });
        }

      } catch (error) {
        console.error('Move error:', error);
        socket.emit('error', { message: 'Failed to make move' });
      }
    });

    // Handle disconnection
    socket.on('disconnect', () => {
      console.log(`User disconnected: ${socket.username}`);
      
      if (socket.gameId) {
        const gameData = activeGames.get(socket.gameId);
        if (gameData) {
          // Handle player disconnection logic
          socket.to(socket.gameId).emit('playerDisconnected', {
            playerId: socket.userId,
            username: socket.username
          });
        }
      }
    });
  });
};

// Helper functions
async function findWaitingGame() {
  return await Game.findOne({
    'players.black': null,
    'gameState.isGameOver': false
  });
}

async function createNewGame(whitePlayerId) {
  const game = new Game({
    players: {
      white: whitePlayerId,
      black: null
    }
  });
  
  return await game.save();
}

async function updatePlayerStats(game) {
  // Update player statistics based on game result
  const whitePlayer = await User.findById(game.players.white);
  const blackPlayer = await User.findById(game.players.black);

  whitePlayer.gamesPlayed += 1;
  blackPlayer.gamesPlayed += 1;

  if (game.gameState.winner === 'white') {
    whitePlayer.wins += 1;
    blackPlayer.losses += 1;
  } else if (game.gameState.winner === 'black') {
    blackPlayer.wins += 1;
    whitePlayer.losses += 1;
  } else {
    whitePlayer.draws += 1;
    blackPlayer.draws += 1;
  }

  await whitePlayer.save();
  await blackPlayer.save();
}