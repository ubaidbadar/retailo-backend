import { Hono } from 'hono';
import branchController from '../controllers/branch';
import requirePermission, { requireMember } from '../middlewares/permission_guard';
import validateBody from '../validations/validator';
import branchSchema from '../validations/branch';

/** The store's address and phone, printed on receipts. One store has one branch, so none are added or closed. */
const branchRouter = new Hono();

branchRouter.get('/', requireMember, branchController.list);
branchRouter.get('/:id', requireMember, branchController.get);
branchRouter.patch('/:id', requirePermission('settings:manage'), validateBody(branchSchema.partial()), branchController.update);

export default branchRouter;
