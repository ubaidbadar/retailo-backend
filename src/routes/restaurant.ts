import { Hono } from 'hono';
import restaurantController from '../controllers/restaurant';
import validateBody from '../validations/validator';
import onboardingSchema from '../validations/onboarding';
import { transferOwnershipSchema } from '../validations/restaurant_owner';
import requireWeb from '../middlewares/require_web';
import requireFreshSession from '../middlewares/require_fresh_session';

/** One installation is one store: it is set up once, and cannot be deleted from the app. */
const restaurantRouter = new Hono();

restaurantRouter.get('/restaurants', requireWeb, restaurantController.list);
restaurantRouter.post('/onboarding', requireWeb, validateBody(onboardingSchema), restaurantController.onboarding);
restaurantRouter.post('/restaurant/transfer', requireWeb, requireFreshSession, validateBody(transferOwnershipSchema), restaurantController.transferOwnership);
restaurantRouter.post('/restaurant/leave', requireWeb, restaurantController.leaveRestaurant);

export default restaurantRouter;
