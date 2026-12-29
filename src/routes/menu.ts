import { Hono } from 'hono';
import menuController from '../controllers/menu';
import requirePermission from '../middlewares/permission_guard';
import validateBody from '../validations/validator';
import { bulkMenuSchema, menuCategorySchema, menuCategoryUpdateSchema, menuItemSchema, menuItemUpdateSchema, menuPrioritySchema, stockCountSchema } from '../validations/menu';

/** Products, their categories and their stock. */
const menuRouter = new Hono();

menuRouter.get('/', requirePermission('menu:view'), menuController.getMenu);

menuRouter.post('/categories', requirePermission('menu:update'), validateBody(menuCategorySchema), menuController.createCategory);
menuRouter.patch('/categories/:id/priority', requirePermission('menu:update'), validateBody(menuPrioritySchema), menuController.updateCategoryPriority);
menuRouter.patch('/categories/:id', requirePermission('menu:update'), validateBody(menuCategoryUpdateSchema), menuController.updateCategory);
menuRouter.delete('/categories/:id', requirePermission('menu:update'), menuController.deleteCategory);

menuRouter.post('/items', requirePermission('menu:update'), validateBody(menuItemSchema), menuController.createMenuItem);
menuRouter.patch('/items/:id', requirePermission('menu:update'), validateBody(menuItemUpdateSchema), menuController.updateMenuItem);
menuRouter.delete('/items/:id', requirePermission('menu:update'), menuController.deleteMenuItem);
menuRouter.post('/bulk', requirePermission('menu:update'), validateBody(bulkMenuSchema), menuController.bulkMenuImport);

menuRouter.post('/stock/count', requirePermission('menu:stock'), validateBody(stockCountSchema), menuController.countStock);
menuRouter.get('/items/:id/history', requirePermission('menu:view'), menuController.stockHistory);

export default menuRouter;
