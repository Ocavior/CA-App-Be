// routes/pushRoutes.js
const PushController = require('../controllers/PushController');
const { authenticateToken } = require('../middleware/auth');

const pushRoutes = {
    routes: [
        {
            method: 'POST',
            path: '/devices/register',
            middleware: [authenticateToken],
            handler: PushController.registerDevice,
            description: 'Register a phone for WhatsApp reply push notifications'
        },
        {
            method: 'DELETE',
            path: '/devices/:deviceId',
            middleware: [authenticateToken],
            handler: PushController.deleteDevice,
            description: 'Stop push notifications to a phone'
        },
        {
            method: 'POST',
            path: '/whatsapp/webhook/:secret',
            handler: PushController.receiveWhatsappWebhook,
            description: 'WapBlaster webhook: forwarded to the WhatsApp backend, and pushes new replies'
        },
    ],

    registerRoutes: function (router) {
        this.routes.forEach(route => {
            const { method, path, middleware, handler } = route;
            if (middleware && middleware.length > 0) {
                router.addRoute(method, path, [...middleware, handler]);
            } else {
                router.addRoute(method, path, handler);
            }
        });
    }
};

module.exports = pushRoutes;
