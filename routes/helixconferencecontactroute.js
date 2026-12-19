const express=require("express");
const router=express.Router();
const adminDashboardAuth=require("../middlewares/adminDashboardAuth");
const {PostContactForm,GetContactForm}=require("../controllers/helixconferencecontactcontroller")
const {validateContact}=require("../Validtors/helixconferencecontactvalidators")
router.post("/contactform",validateContact,PostContactForm)
router.get("/getcontactform",adminDashboardAuth,GetContactForm)
module.exports=router;