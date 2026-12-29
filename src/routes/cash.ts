import { Hono } from 'hono';
import cashController from '../controllers/cash';
import requirePermission from '../middlewares/permission_guard';
import validateBody from '../validations/validator';
import cashEntrySchema from '../validations/cash';

const cashRouter = new Hono();

cashRouter.get('/', requirePermission('cash:view'), cashController.get);
cashRouter.post('/', requirePermission('cash:manage'), validateBody(cashEntrySchema), cashController.create);
cashRouter.delete('/:id', requirePermission('cash:manage'), cashController.remove);

export default cashRouter;
