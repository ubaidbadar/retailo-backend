import { Hono } from 'hono';
import purchaseController from '../controllers/purchase';
import supplierController from '../controllers/supplier';
import requirePermission from '../middlewares/permission_guard';
import validateBody from '../validations/validator';
import { purchaseSchema, supplierEntrySchema, supplierSchema, supplierUpdateSchema } from '../validations/purchase';

export const purchaseRouter = new Hono();
purchaseRouter.get('/', requirePermission('purchases:view'), purchaseController.list);
purchaseRouter.post('/', requirePermission('purchases:manage'), validateBody(purchaseSchema), purchaseController.create);
purchaseRouter.get('/:id', requirePermission('purchases:view'), purchaseController.get);
purchaseRouter.post('/:id/cancel', requirePermission('purchases:manage'), purchaseController.cancel);

export const supplierRouter = new Hono();
supplierRouter.get('/', requirePermission('purchases:view'), supplierController.list);
supplierRouter.post('/', requirePermission('purchases:manage'), validateBody(supplierSchema), supplierController.create);
supplierRouter.get('/:id', requirePermission('purchases:view'), supplierController.get);
supplierRouter.patch('/:id', requirePermission('purchases:manage'), validateBody(supplierUpdateSchema), supplierController.update);
supplierRouter.delete('/:id', requirePermission('purchases:manage'), supplierController.delete);
supplierRouter.post('/:id/khata', requirePermission('purchases:pay'), validateBody(supplierEntrySchema), supplierController.entry);
