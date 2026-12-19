const express=require("express");
const router2=express.Router();
const adminDashboardAuth=require("../middlewares/adminDashboardAuth");
const {validateHelixSyngery}=require("../Validtors/helixconferencecontactvalidators");
const {helixsynergyController,getAllSynergyMessages}=require("../controllers/helixsyngerycontroller")
 router2.post("/contactform",validateHelixSyngery,helixsynergyController);
 router2.get("/getmessages",adminDashboardAuth,getAllSynergyMessages);
module.exports=router2;
