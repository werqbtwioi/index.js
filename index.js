const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);

const io = socketIo(server, {
    cors: {
        origin: "*",
        methods: ["GET", "POST"]
    }
});

console.log('🚀 MXM Messenger Server запускается...');

// Хранилища
const users = new Map();
const messages = new Map();
const contexts = new Map();
const messageIds = new Set();
const friendRequests = new Map();

// Инициализируем основной контекст
contexts.set('general', {
    id: 'general',
    name: 'Основной чат',
    description: 'Общий чат для всех',
    duration: Infinity,
    createdBy: 'system',
    createdAt: new Date().toISOString(),
    expiresAt: null,
    participants: []
});
messages.set('general', []);

// API маршруты
app.get('/', (req, res) => {
    res.json({ 
        message: 'MXM Social 1.0 🚀',
        status: 'online',
        version: '1.0',
        features: [
            'Соц. сеть интерфейс', 
            'Голосовые статусы', 
            'Стена профиля', 
            'Контексты',
            'Система друзей',
            'Лайки и репосты',
            'Telegram-стиль голосовых',
            'Поиск ВКонтакте-стиль'
        ]
    });
});

app.get('/api/stats', (req, res) => {
    const onlineUsers = Array.from(users.values()).map(u => ({
        id: u.id,
        username: u.username,
        lastSeen: u.lastSeen
    }));
    
    res.json({
        online: users.size,
        contexts: contexts.size,
        totalMessages: Array.from(messages.values()).flat().length,
        friendRequests: friendRequests.size,
        onlineUsers: onlineUsers,
        timestamp: new Date().toISOString()
    });
});

app.get('/api/online', (req, res) => {
    const onlineList = Array.from(users.values()).map(user => ({
        id: user.id,
        username: user.username,
        avatar: user.avatar,
        status: user.status,
        lastSeen: user.lastSeen,
        currentContext: user.currentContext
    }));
    
    res.json({
        count: onlineList.length,
        users: onlineList,
        timestamp: new Date().toISOString()
    });
});

// Socket.io обработка
io.on('connection', (socket) => {
    console.log('✅ Подключение:', socket.id.substring(0, 8));
    
    socket.emit('connected', {
        message: 'Добро пожаловать в MXM Social!',
        timestamp: new Date().toISOString(),
        serverTime: Date.now()
    });
    
    socket.on('user_update', (userData) => {
        console.log(`👤 Пользователь: ${userData.username}`);
        
        users.set(socket.id, {
            ...userData,
            socketId: socket.id,
            online: true,
            lastSeen: new Date().toISOString(),
            currentContext: 'general',
            friends: userData.friends || [],
            posts: userData.posts || []
        });
        
        socket.broadcast.emit('user_online', {
            userId: userData.id,
            userName: userData.username,
            avatar: userData.avatar,
            status: userData.status || 'В сети'
        });
        
        // Отправляем обновленный список онлайн пользователей
        io.emit('online_users_updated', {
            count: users.size,
            timestamp: new Date().toISOString()
        });
    });
    
    socket.on('context_created', (contextData) => {
        console.log(`➕ Новый контекст: ${contextData.name}`);
        
        contexts.set(contextData.id, contextData);
        messages.set(contextData.id, []);
        
        io.emit('context_created', contextData);
        
        // Уведомляем всех о новом контексте
        socket.broadcast.emit('new_context_notification', {
            contextName: contextData.name,
            createdBy: contextData.createdBy,
            userName: users.get(socket.id)?.username || 'Пользователь',
            timestamp: new Date().toISOString()
        });
    });
    
    socket.on('send_message', (messageData) => {
        const user = users.get(socket.id);
        if (!user) return;
        
        // Улучшенная проверка дублирования
        const messageKey = `${messageData.id}_${messageData.sender}_${Date.now()}`;
        
        if (messageIds.has(messageKey)) {
            console.log('⚠️ Пропускаем дубликат:', messageKey);
            return;
        }
        
        messageIds.add(messageKey);
        
        // Ограничиваем размер хранилища
        if (messageIds.size > 10000) {
            const firstKey = messageIds.values().next().value;
            messageIds.delete(firstKey);
        }
        
        console.log(`📨 [${messageData.contextId}] ${user.username}: ${messageData.text?.substring(0, 50) || 'сообщение'}`);
        
        // Сохраняем сообщение
        const contextMessages = messages.get(messageData.contextId) || [];
        
        // Проверяем, нет ли уже такого сообщения по ID
        const existingIndex = contextMessages.findIndex(msg => msg.id === messageData.id);
        if (existingIndex === -1) {
            contextMessages.push({
                ...messageData,
                serverTimestamp: new Date().toISOString(),
                delivered: true
            });
        }
        
        messages.set(messageData.contextId, contextMessages);
        
        // Ограничиваем историю
        if (contextMessages.length > 200) {
            contextMessages.splice(0, 50);
        }
        
        // Отправляем всем
        io.emit('new_message', {
            ...messageData,
            delivered: true,
            serverTimestamp: new Date().toISOString()
        });
    });
    
    socket.on('new_post', (postData) => {
        const user = users.get(socket.id);
        if (!user) return;
        
        console.log(`📝 Новый пост от ${user.username}`);
        
        // Обновляем посты пользователя на сервере
        const currentUser = users.get(socket.id);
        if (currentUser) {
            if (!currentUser.posts) currentUser.posts = [];
            currentUser.posts.push({
                ...postData,
                serverTimestamp: new Date().toISOString()
            });
            users.set(socket.id, currentUser);
        }
        
        socket.broadcast.emit('new_post_received', {
            ...postData,
            userName: user.username,
            avatar: user.avatar,
            userId: user.id
        });
        
        // Отправляем уведомления друзьям
        if (user.friends && user.friends.length > 0) {
            user.friends.forEach(friendId => {
                const friendSocket = Array.from(users.entries())
                    .find(([id, u]) => u.id === friendId)?.[0];
                
                if (friendSocket) {
                    io.to(friendSocket).emit('friend_new_post', {
                        userName: user.username,
                        postId: postData.id,
                        postText: postData.text?.substring(0, 100) || 'новый пост',
                        timestamp: new Date().toISOString(),
                        avatar: user.avatar
                    });
                }
            });
        }
    });
    
    socket.on('voice_status', (voiceData) => {
        const user = users.get(socket.id);
        if (!user) return;
        
        console.log(`🎤 Голосовой статус от ${user.username}`);
        
        // Обновляем голосовой статус пользователя на сервере
        const currentUser = users.get(socket.id);
        if (currentUser) {
            currentUser.voiceStatus = {
                ...voiceData,
                uploadedAt: new Date().toISOString()
            };
            users.set(socket.id, currentUser);
        }
        
        socket.broadcast.emit('voice_status_received', {
            ...voiceData,
            userName: user.username,
            avatar: user.avatar,
            userId: user.id
        });
        
        // Уведомляем друзей о новом голосовом статусе
        if (user.friends && user.friends.length > 0) {
            user.friends.forEach(friendId => {
                const friendSocket = Array.from(users.entries())
                    .find(([id, u]) => u.id === friendId)?.[0];
                
                if (friendSocket) {
                    io.to(friendSocket).emit('friend_voice_status', {
                        userName: user.username,
                        userId: user.id,
                        timestamp: new Date().toISOString(),
                        avatar: user.avatar
                    });
                }
            });
        }
    });
    
    socket.on('typing', (data) => {
        const user = users.get(socket.id);
        if (user) {
            socket.broadcast.emit('user_typing', {
                userId: user.id,
                userName: user.username,
                contextId: data.contextId,
                avatar: user.avatar
            });
        }
    });
    
    socket.on('stop_typing', (data) => {
        socket.broadcast.emit('user_stopped_typing', {
            userId: socket.id,
            contextId: data.contextId
        });
    });
    
    // ================= НОВЫЕ СОЦИАЛЬНЫЕ ФУНКЦИИ =================
    
    socket.on('friend_request', (data) => {
        const user = users.get(socket.id);
        if (!user) return;
        
        console.log(`🤝 Заявка в друзья от ${user.username} к ${data.toUserName}`);
        
        // Сохраняем заявку
        const requestId = `friend_req_${user.id}_${data.toUserId}_${Date.now()}`;
        friendRequests.set(requestId, {
            id: requestId,
            fromUserId: user.id,
            fromUserName: user.username,
            toUserId: data.toUserId,
            toUserName: data.toUserName,
            timestamp: new Date().toISOString(),
            status: 'pending'
        });
        
        // Находим пользователя которому отправляем заявку
        const targetSocketId = Array.from(users.entries())
            .find(([id, u]) => u.id === data.toUserId)?.[0];
        
        if (targetSocketId) {
            // Отправляем уведомление целевому пользователю
            io.to(targetSocketId).emit('friend_request_received', {
                requestId: requestId,
                fromUserId: user.id,
                fromUserName: user.username,
                fromUserAvatar: user.avatar,
                toUserId: data.toUserId,
                toUserName: data.toUserName,
                timestamp: new Date().toISOString()
            });
            
            console.log(`📨 Уведомление отправлено пользователю ${data.toUserName}`);
        }
        
        // Также отправляем всем для обновления UI
        socket.broadcast.emit('friend_request_broadcast', {
            fromUserId: user.id,
            fromUserName: user.username,
            avatar: user.avatar
        });
    });
    
    socket.on('friend_action', (data) => {
        const user = users.get(socket.id);
        if (!user) return;
        
        const { action, friendId, friendName, requestId } = data;
        
        console.log(`👥 Действие с другом: ${action} между ${user.username} и ${friendName}`);
        
        // Находим друга
        const friendSocketId = Array.from(users.entries())
            .find(([id, u]) => u.id === friendId)?.[0];
        
        if (requestId) {
            // Обновляем статус заявки
            const request = friendRequests.get(requestId);
            if (request) {
                request.status = action === 'accepted' ? 'accepted' : 'rejected';
                request.updatedAt = new Date().toISOString();
                friendRequests.set(requestId, request);
            }
        }
        
        if (friendSocketId) {
            switch (action) {
                case 'added':
                case 'accepted':
                    // Обновляем списки друзей у обоих пользователей
                    const currentUser = users.get(socket.id);
                    const friendUser = users.get(friendSocketId);
                    
                    if (currentUser) {
                        if (!currentUser.friends) currentUser.friends = [];
                        if (!currentUser.friends.includes(friendId)) {
                            currentUser.friends.push(friendId);
                        }
                        users.set(socket.id, currentUser);
                    }
                    
                    if (friendUser) {
                        if (!friendUser.friends) friendUser.friends = [];
                        if (!friendUser.friends.includes(user.id)) {
                            friendUser.friends.push(user.id);
                        }
                        users.set(friendSocketId, friendUser);
                    }
                    
                    // Уведомляем друга
                    io.to(friendSocketId).emit('friend_added', {
                        userId: user.id,
                        userName: user.username,
                        avatar: user.avatar,
                        timestamp: new Date().toISOString()
                    });
                    
                    // Уведомляем всех об обновлении статусов
                    io.emit('friendship_created', {
                        user1Id: user.id,
                        user1Name: user.username,
                        user2Id: friendId,
                        user2Name: friendName,
                        timestamp: new Date().toISOString()
                    });
                    break;
                    
                case 'removed':
                    // Удаляем из друзей
                    const currentUser2 = users.get(socket.id);
                    const friendUser2 = users.get(friendSocketId);
                    
                    if (currentUser2 && currentUser2.friends) {
                        currentUser2.friends = currentUser2.friends.filter(id => id !== friendId);
                        users.set(socket.id, currentUser2);
                    }
                    
                    if (friendUser2 && friendUser2.friends) {
                        friendUser2.friends = friendUser2.friends.filter(id => id !== user.id);
                        users.set(friendSocketId, friendUser2);
                    }
                    
                    io.to(friendSocketId).emit('friend_removed', {
                        userId: user.id,
                        userName: user.username,
                        timestamp: new Date().toISOString()
                    });
                    break;
                    
                case 'rejected':
                    io.to(friendSocketId).emit('friend_request_rejected', {
                        userId: user.id,
                        userName: user.username,
                        timestamp: new Date().toISOString()
                    });
                    break;
            }
        }
        
        // Обновляем онлайн статус для всех
        io.emit('friends_status_update', {
            userId: user.id,
            friendId: friendId,
            action: action,
            timestamp: new Date().toISOString()
        });
    });
    
    socket.on('post_liked', (data) => {
        const user = users.get(socket.id);
        if (!user) return;
        
        console.log(`❤️ ${user.username} лайкнул пост ${data.postId}`);
        
        // Находим автора поста
        const authorSocketId = Array.from(users.entries())
            .find(([id, u]) => u.id === data.toUserId)?.[0];
        
        if (authorSocketId) {
            // Отправляем уведомление автору поста
            io.to(authorSocketId).emit('post_liked_notification', {
                postId: data.postId,
                fromUserId: user.id,
                fromUserName: user.username,
                toUserId: data.toUserId,
                toUserName: data.toUserName,
                timestamp: new Date().toISOString(),
                avatar: user.avatar
            });
        }
        
        // Обновляем счетчики лайков для всех кто видит этот пост
        io.emit('post_likes_updated', {
            postId: data.postId,
            likesCount: data.likesCount || 1,
            likedBy: user.id,
            likedByName: user.username,
            timestamp: new Date().toISOString()
        });
    });
    
    socket.on('post_reposted', (data) => {
        const user = users.get(socket.id);
        if (!user) return;
        
        console.log(`🔄 ${user.username} репостнул пост ${data.postId} от ${data.toUserName}`);
        
        // Находим автора оригинального поста
        const authorSocketId = Array.from(users.entries())
            .find(([id, u]) => u.id === data.toUserId)?.[0];
        
        if (authorSocketId) {
            // Уведомляем автора
            io.to(authorSocketId).emit('post_reposted_notification', {
                postId: data.postId,
                fromUserId: user.id,
                fromUserName: user.username,
                toUserId: data.toUserId,
                toUserName: data.toUserName,
                timestamp: new Date().toISOString(),
                avatar: user.avatar
            });
        }
        
        // Уведомляем друзей пользователя о репосте
        socket.broadcast.emit('new_repost', {
            userId: user.id,
            userName: user.username,
            postId: data.postId,
            originalAuthor: data.toUserName,
            timestamp: new Date().toISOString(),
            avatar: user.avatar
        });
    });
    
    socket.on('new_comment', (data) => {
        const user = users.get(socket.id);
        if (!user) return;
        
        console.log(`💬 Новый комментарий от ${user.username} к посту ${data.postId}`);
        
        // Находим автора поста
        const authorSocketId = Array.from(users.entries())
            .find(([id, u]) => u.id === data.postAuthorId)?.[0];
        
        if (authorSocketId && authorSocketId !== socket.id) {
            io.to(authorSocketId).emit('new_comment_notification', {
                postId: data.postId,
                commentId: data.commentId,
                fromUserId: user.id,
                fromUserName: user.username,
                commentText: data.commentText.substring(0, 100),
                timestamp: new Date().toISOString(),
                avatar: user.avatar
            });
        }
        
        // Уведомляем всех кто прокомментировал этот пост
        socket.broadcast.emit('comment_added', {
            postId: data.postId,
            commentId: data.commentId,
            userId: user.id,
            userName: user.username,
            commentText: data.commentText,
            timestamp: new Date().toISOString(),
            avatar: user.avatar
        });
    });
    
    socket.on('get_notifications', (data) => {
        const user = users.get(socket.id);
        if (!user) return;
        
        console.log(`📨 Запрос уведомлений для ${user.username}`);
        
        // Находим заявки в друзья для этого пользователя
        const userFriendRequests = Array.from(friendRequests.values())
            .filter(req => req.toUserId === user.id && req.status === 'pending')
            .map(req => ({
                id: req.id,
                type: 'friend_request',
                fromUserId: req.fromUserId,
                fromUserName: req.fromUserName,
                message: 'хочет добавить вас в друзья',
                timestamp: req.timestamp,
                read: false
            }));
        
        const notifications = [
            ...userFriendRequests,
            {
                id: 'notif_sys_1',
                type: 'system',
                fromUserName: 'Система MXM',
                message: 'Добро пожаловать в MXM Messenger!',
                timestamp: new Date(Date.now() - 3600000).toISOString(),
                read: true,
                avatar: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#667eea"/><text x="50" y="65" font-size="45" text-anchor="middle" fill="white">MXM</text></svg>'
            }
        ];
        
        socket.emit('notifications_list', {
            notifications: notifications,
            unreadCount: notifications.filter(n => !n.read).length,
            timestamp: new Date().toISOString()
        });
    });
    
    socket.on('get_online_friends', (data) => {
        const user = users.get(socket.id);
        if (!user || !user.friends) {
            socket.emit('online_friends_list', {
                friends: [],
                count: 0,
                timestamp: new Date().toISOString()
            });
            return;
        }
        
        const onlineFriends = Array.from(users.values())
            .filter(u => user.friends.includes(u.id))
            .map(friend => ({
                id: friend.id,
                username: friend.username,
                avatar: friend.avatar,
                status: friend.status || 'В сети',
                lastSeen: friend.lastSeen,
                voiceStatus: friend.voiceStatus
            }));
        
        socket.emit('online_friends_list', {
            friends: onlineFriends,
            count: onlineFriends.length,
            timestamp: new Date().toISOString()
        });
    });
    
    socket.on('ping', (data) => {
        socket.emit('pong', {
            timestamp: new Date().toISOString(),
            serverTime: Date.now(),
            message: 'Сервер работает стабильно',
            pingId: data?.pingId || 'unknown'
        });
    });
    
    socket.on('user_update_extended', (userData) => {
        const user = users.get(socket.id);
        if (!user) return;
        
        console.log(`🔄 Обновление профиля пользователя: ${userData.username}`);
        
        // Обновляем данные пользователя
        users.set(socket.id, {
            ...user,
            ...userData,
            socketId: socket.id,
            online: true,
            lastSeen: new Date().toISOString()
        });
        
        // Уведомляем всех друзей об обновлении профиля
        socket.broadcast.emit('user_profile_updated', {
            userId: userData.id,
            username: userData.username,
            avatar: userData.avatar,
            status: userData.status,
            friends: userData.friends || [],
            timestamp: new Date().toISOString()
        });
    });
    
    socket.on('disconnect', () => {
        const user = users.get(socket.id);
        if (user) {
            console.log(`❌ Отключение: ${user.username}`);
            
            // Обновляем статус на оффлайн но сохраняем данные
            users.set(socket.id, {
                ...user,
                online: false,
                lastSeen: new Date().toISOString()
            });
            
            socket.broadcast.emit('user_offline', {
                userId: user.id,
                userName: user.username,
                lastSeen: new Date().toISOString()
            });
            
            // Обновляем онлайн счетчик
            io.emit('online_users_updated', {
                count: Array.from(users.values()).filter(u => u.online).length,
                timestamp: new Date().toISOString()
            });
        }
    });
});

// ================= СЕРВЕРНЫЕ ТАЙМЕРЫ И СТАТИСТИКА =================

// Обновление статистики в реальном времени
setInterval(() => {
    const onlineUsers = Array.from(users.values())
        .filter(u => u.online)
        .map(u => ({
            id: u.id,
            username: u.username,
            avatar: u.avatar,
            status: u.status || 'В сети',
            lastSeen: u.lastSeen
        }));
    
    io.emit('realtime_stats', {
        onlineCount: onlineUsers.length,
        activeContexts: contexts.size,
        totalMessages: Array.from(messages.values()).reduce((acc, msgs) => acc + msgs.length, 0),
        friendRequests: friendRequests.size,
        onlineUsers: onlineUsers,
        timestamp: new Date().toISOString()
    });
}, 30000); // Каждые 30 секунд

// Очистка старых заявок в друзья (старше 7 дней)
setInterval(() => {
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    let cleanedCount = 0;
    
    friendRequests.forEach((request, id) => {
        const requestDate = new Date(request.timestamp);
        if (requestDate < weekAgo) {
            friendRequests.delete(id);
            cleanedCount++;
        }
    });
    
    if (cleanedCount > 0) {
        console.log(`🧹 Очищено ${cleanedCount} старых заявок в друзья`);
    }
}, 3600000); // Каждый час

const PORT = 3000;
server.listen(PORT, () => {
    console.log('='.repeat(60));
    console.log('🎯 MXM SOCIAL 1.0 ЗАПУЩЕН!');
    console.log('🔗 Сервер: http://localhost:' + PORT);
    console.log('');
    console.log('✨ ФИЧКИ:');
    console.log('   • Соц. сеть интерфейс (чаты слева, профиль справа)');
    console.log('   • Стена профиля с постами и репостами');
    console.log('   • Голосовые статусы на профиле (Telegram-стиль)');
    console.log('   • Контексты с таймерами');
    console.log('   • Система друзей и уведомлений');
    console.log('   • Лайки и комментарии к постам');
    console.log('   • Поиск в стиле ВКонтакте');
    console.log('   • Голосовые сообщения Telegram-стиль');
    console.log('='.repeat(60));
});