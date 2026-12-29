import { Hono } from 'hono';
import orderController from '../controllers/order';
import requirePermission from '../middlewares/permission_guard';
import validateBody from '../validations/validator';
import { orderCreateSchema, orderReturnSchema } from '../validations/order';

const orderRouter = new Hono();

orderRouter.get('/', requirePermission('orders:view'), orderController.list);
orderRouter.post('/', requirePermission('orders:create'), validateBody(orderCreateSchema), orderController.create);
orderRouter.get('/history', requirePermission('orders:view'), orderController.history);
orderRouter.get('/stream', requirePermission('orders:view'), orderController.stream);
orderRouter.get('/:id', requirePermission('orders:view'), orderController.get);
orderRouter.get('/:id/timeline', requirePermission('orders:view'), orderController.timeline);
orderRouter.post('/:id/return', requirePermission('orders:return'), validateBody(orderReturnSchema), orderController.return);
orderRouter.post('/:id/cancel', requirePermission('orders:cancel'), orderController.cancel);

export default orderRouter;
