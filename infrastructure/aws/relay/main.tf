# Shall Control Center — AWS relay (Mode C), spec §31–§32.
# GATED: deploy defaults to false. Applying with deploy=true requires:
#   1. reports/aws-cost-assessment-2026-11-26.md accepted by the owner
#   2. a budget alarm (see budget.tf) created BEFORE the instance
#   3. a scoped, expiring owner authorization recorded in the approvals table (ADR-004)

terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.0" }
  }
}

variable "region"        { default = "eu-central-1" }
variable "deploy"        { type = bool, default = false, description = "Master gate. false = zero resources." }
variable "instance_type" { default = "t3.micro" }
variable "relay_port"    { default = 3100 }
variable "owner_cidr"    { description = "CIDR allowed to reach the relay (owner devices only)" }

provider "aws" {
  region = var.region
  default_tags { tags = { Project = "shall-control-center", ManagedBy = "terraform", CostCenter = "shall-relay" } }
}

# --- free-tier-sized relay host ------------------------------------------------
data "aws_ami" "al2023_arm" {
  count       = var.deploy ? 1 : 0
  most_recent = true
  owners      = ["amazon"]
  filter { name = "name", values = ["al2023-ami-2023.*-arm64"] }
}

resource "aws_security_group" "relay" {
  count       = var.deploy ? 1 : 0
  name_prefix = "shall-relay-"
  description = "Shall relay: owner CIDR only, no public ingress beyond relay port"
  ingress {
    from_port   = var.relay_port
    to_port     = var.relay_port
    protocol    = "tcp"
    cidr_blocks = [var.owner_cidr]
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_instance" "relay" {
  count                  = var.deploy ? 1 : 0
  ami                    = data.aws_ami.al2023_arm[0].id
  instance_type          = var.instance_type
  vpc_security_group_ids = [aws_security_group.relay[0].id]
  root_block_device { volume_size = 8, volume_type = "gp3" }
  user_data = <<-EOS
    #!/bin/bash
    dnf install -y nodejs
    # apps/remote-relay is deployed here by scripts/deploy-relay.mjs (not yet scheduled).
  EOS
}

output "relay_public_ip" { value = var.deploy ? aws_instance.relay[0].public_ip : null }
